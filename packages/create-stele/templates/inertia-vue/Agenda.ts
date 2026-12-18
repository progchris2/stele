import { Link, router, usePage } from "@inertiajs/vue3";
import { defineComponent, h } from "vue";

export default defineComponent({
  inheritAttrs: false,
  setup() {
    const page = usePage<{
      slots: string[];
      personal: boolean;
      saved: string;
    }>();
    return () => {
      const props = page.props;
      return h("main", [
        h("small", "Stele / Inertia / Vue"),
        h("h1", "Workshop agenda"),
        h(Link, { href: props.personal ? "/" : "/?filter=saved" }, () =>
          props.personal ? "All workshops" : "My workshop",
        ),
        !props.slots.length && h("p", "Choose a workshop to save it here."),
        ...props.slots.map((slot) =>
          h("article", { key: slot }, [
            h("p", slot),
            slot === props.saved
              ? h("strong", "Saved")
              : h(
                  "button",
                  { onClick: () => router.post("/", { slot }) },
                  "Save workshop",
                ),
          ]),
        ),
      ]);
    };
  },
});
