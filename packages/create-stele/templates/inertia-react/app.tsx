import "./style.css";
import { createInertiaApp, Link, router } from "@inertiajs/react";

function Agenda({
  slots,
  saved,
  personal,
}: {
  slots: string[];
  saved: string;
  personal: boolean;
}) {
  return (
    <main>
      <small>Stele / Inertia / React</small>
      <h1>Workshop agenda</h1>
      <Link href={personal ? "/" : "/?filter=saved"}>
        {personal ? "All workshops" : "My workshop"}
      </Link>
      {!slots.length && <p>Choose a workshop to save it here.</p>}
      {slots.map((slot) => (
        <article key={slot}>
          <p>{slot}</p>
          {slot === saved ? (
            <strong>Saved</strong>
          ) : (
            <button onClick={() => router.post("/", { slot })}>
              Save workshop
            </button>
          )}
        </article>
      ))}
    </main>
  );
}

void createInertiaApp({
  progress: false,
  resolve(name) {
    if (name !== "Agenda") throw new Error("Missing page " + name);
    return Agenda;
  },
});
