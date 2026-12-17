import { describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { PassThrough } from "node:stream";
import { resolve } from "node:path";
import { ServerSession } from "./performance-confirmation-session";
import { OwnedChildren, captureOutput, bounded, type OwnedChild } from "./performance-confirmation-supervision";
import { compareEnvironment, observeEnvironment, requireEnvironment } from "./performance-confirmation-environment";
import { config } from "./performance-confirmation-metrics";
import historicalConfig from "./performance-confirmation-config.json";

const script = 'process.on("SIGTERM",()=>{}); console.log(JSON.stringify({ready:true,parentPid:process.ppid,pid:process.pid})); setInterval(()=>{},1000);';
async function ready(child:OwnedChild) {
  const received=await bounded(once(child.child.stdout!,"data"),2000);
  if(received.timedOut) throw new Error("Fixture readiness timed out");
  return JSON.parse(String(received.value[0]));
}

describe("PERF01 parent-owned supervision and frozen environment",()=>{
  it("preserves every historical metric limit and schedule",()=>{
    for(const [key,value] of Object.entries(historicalConfig)) {
      if(!["schema","label","recoveryRule"].includes(key)) expect(config[key as keyof typeof config],key).toEqual(value);
    }
    expect(config.watchdogMs).toBe(300000);
    expect(config.totalOfferWindowMs).toBe(225000);
  });
  it("checks each explicit environment field exactly, rejecting unknown fields",()=>{
    const environment=config.environment.contract;
    expect(compareEnvironment(structuredClone(environment)).matches).toBe(true);
    for(const field of config.environment.allowedFields) {
      const changed:any=structuredClone(environment);
      changed[field]=field==="cpuModels"?["other CPU"]:typeof changed[field]==="number"?changed[field]+1:"different";
      const result=compareEnvironment(changed);
      expect(result.matches,field).toBe(false);
      expect(result.mismatches).toContain(field);
      expect(() => requireEnvironment(changed)).toThrow("Frozen environment mismatch");
    }
    expect(compareEnvironment({...environment,arbitrary:42} as typeof environment).matches).toBe(false);
  });
  it("SIGKILL of a driver cannot orphan the directly parent-owned server; cleanup touches only owned handles",async()=>{
    const owner=new OwnedChildren({termMs:60,killMs:1000,outputMs:100});
    const server=owner.spawn("owned-server",[process.execPath,"-e",script],process.cwd());
    const driver=owner.spawn("owned-driver",[process.execPath,"-e",script],process.cwd());
    const unrelated=spawn(process.execPath,["-e",script],{stdio:["ignore","pipe","pipe"]});
    const unrelatedExit=once(unrelated,"exit");
    try {
      const [serverIdentity,driverIdentity]=await Promise.all([ready(server),ready(driver),once(unrelated.stdout!,"data")]);
      expect(serverIdentity.parentPid).toBe(process.pid);
      expect(driverIdentity.parentPid).toBe(process.pid);
      driver.child.kill("SIGKILL");
      expect((await bounded(driver.exited,1000)).timedOut).toBe(false);
      const reports=await owner.cleanup();
      expect(reports.every(r=>r.reaped)).toBe(true);
      expect(reports.find(r=>r.role==="owned-server")).toMatchObject({ownership:"direct-parent-child-handle",parentPid:process.pid,sigterm:1,sigkill:1,reaped:true});
      expect(reports.find(r=>r.role==="owned-driver")).toMatchObject({exitSignal:"SIGKILL",sigterm:0,sigkill:0,reaped:true});
      expect(unrelated.exitCode).toBeNull();
      expect(unrelated.signalCode).toBeNull();
      const killSpy=vi.spyOn(unrelated,"kill");
      const forged={...server,pid:unrelated.pid!,child:unrelated} as OwnedChild;
      await expect(owner.stop(forged)).rejects.toThrow("owned child handle");
      expect(killSpy).not.toHaveBeenCalled();killSpy.mockRestore();
    } finally {
      await owner.cleanup();unrelated.kill("SIGKILL");
      expect((await bounded(unrelatedExit,1000)).timedOut).toBe(false);
      unrelated.stdout?.destroy();unrelated.stderr?.destroy();
    }
  },10000);
  it.skipIf(!process.versions.bun)("handshakes real server identity/environment and SIGINT replacement under direct parent ownership",async()=>{
    const reserve=Bun.serve({hostname:"127.0.0.1",port:0,fetch:()=>new Response()});
    const port=reserve.port!;await reserve.stop(true);
    // The qualification command retains the frozen R3 contract on parent and children.
    const expected = process.env.STELE_STRICT_R3 === "1" ? undefined : observeEnvironment();
    const session=new ServerSession(2,port,resolve(import.meta.dirname,"../../.."),import.meta.dirname,expected);
    async function readyGeneration(generation:string,pid:number) {
      const started=performance.now();
      while(performance.now()-started<5000) {
        try {
          const response=await fetch(`http://127.0.0.1:${port}/ready`,{signal:AbortSignal.timeout(500)});
          if(response.status===200 && response.headers.get("x-perf-generation")===generation && Number(response.headers.get("x-perf-pid"))===pid) return;
        }catch {}
        await new Promise(r=>setTimeout(r,10));
      }
      throw new Error("Real fixture readiness deadline");
    }
    try {
      const old=session.metadata().generations[0]!;
      await readyGeneration(old.generation,old.pid);
      const response=await fetch(`http://127.0.0.1:${port}/work`,{method:"POST",body:JSON.stringify({data:"x".repeat(1013)}),signal:AbortSignal.timeout(1000)});
      expect(response.status).toBe(200);expect(await response.text()).toBe("x".repeat(1024));
      const replaced=await session.restart(),replacement=replaced.generations[1]!;
      expect(replaced.parentPid).toBe(process.pid);expect(replaced.signalIssuance?.delivered).toBe(true);expect(replacement.pid).not.toBe(old.pid);
      await readyGeneration(replacement.generation,replacement.pid);
      const outputs=await session.finish();
      expect(outputs).toHaveLength(2);expect(outputs.every(o=>o.reaped && o.exitCode===0 && o.sigkill===0)).toBe(true);
      expect(outputs[0]).toMatchObject({parentPid:process.pid,sigint:1,sigterm:0});
      for(const output of outputs) {
        expect(compareEnvironment(output.started.environmentBefore,expected).matches).toBe(true);
        expect(compareEnvironment(output.final.environmentAfter,expected).matches).toBe(true);
        expect(output.streams.stdout.timedOut).toBe(false);expect(output.streams.stderr.timedOut).toBe(false);
      }
    }finally {await session.finish();}
  },15000);
  it("rejects a genuine handle owned by another registry",async()=>{
    const first=new OwnedChildren({termMs:30,killMs:1000,outputMs:50});
    const second=new OwnedChildren({termMs:30,killMs:1000,outputMs:50});
    const child=second.spawn("other-owner",[process.execPath,"-e",script],process.cwd());
    try {await ready(child);await expect(first.stop(child)).rejects.toThrow("owned child handle");expect(child.exit).toBeNull();}
    finally {await second.cleanup();}
  });
  it("bounds and cancels a stubborn output reader even when close never arrives",async()=>{
    const stream=new PassThrough();
    const destroy=vi.spyOn(stream,"destroy").mockImplementation(()=>stream);
    const capture=captureOutput(stream,4);
    stream.write("abcdefgh");
    const start=performance.now(),result=await capture.finish(30);
    expect(performance.now()-start).toBeLessThan(500);
    expect(result).toMatchObject({text:"abcd",bytes:8,truncated:true,timedOut:true,cancelled:true,closed:false});
    expect(destroy).toHaveBeenCalledOnce();expect(stream.listenerCount("data")).toBe(0);
    destroy.mockRestore();stream.destroy();
  });
  it("bounds stream drain and cleanup even when TERM/KILL and reap fail; retains that failure",async()=>{
    const owner=new OwnedChildren({termMs:30,killMs:30,outputMs:30});
    const child=owner.spawn("simulated-unreapable",[process.execPath,"-e",script],process.cwd());
    const realExit=child.exited;
    let killSpy:ReturnType<typeof vi.spyOn>|undefined;
    try {
      await ready(child);
      child.exited=new Promise(()=>{});
      killSpy=vi.spyOn(child.child,"kill").mockReturnValue(false);
      const start=performance.now(),reports=await owner.cleanup();
      expect(performance.now()-start).toBeLessThan(1000);
      expect(reports[0]).toMatchObject({sigterm:1,sigkill:1,reaped:false,streams:{stdout:{timedOut:true,cancelled:true},stderr:{timedOut:true,cancelled:true}}});
      expect(reports[0]!.errors).toContain("Owned child did not reap by kill deadline");
    } finally {
      killSpy?.mockRestore();child.child.kill("SIGKILL");
      expect((await bounded(realExit,1000)).timedOut).toBe(false);
    }
  },10000);
});
