<script lang="ts">
  import { Link, router } from "@inertiajs/svelte";
  let { slots, saved, personal }: { slots: string[]; saved: string; personal: boolean } = $props();
</script>

<main>
  <small>Stele / Inertia / Svelte</small>
  <h1>Workshop agenda</h1>
  <Link href={personal ? "/" : "/?filter=saved"}>{personal ? "All workshops" : "My workshop"}</Link>
  {#each slots as slot (slot)}
    <article>
      <p>{slot}</p>
      {#if slot === saved}
        <strong>Saved</strong>
      {:else}
        <button onclick={() => router.post("/", {slot})}>Save workshop</button>
      {/if}
    </article>
  {:else}
    <p>Choose a workshop to save it here.</p>
  {/each}
</main>
