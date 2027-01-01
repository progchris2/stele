import { event, LocalEvents } from "stele-events";

const reserved = event("stock.reserved", (raw) => raw as { sku: string });

function useEvents(events: LocalEvents): void {
  events.subscribe(reserved, (data) => {
    const sku: string = data.sku;
    void sku;
    // @ts-expect-error Subscribers receive a readonly payload.
    data.sku = "B";
  });
  void events.publish(reserved, { sku: "A" });
  // @ts-expect-error Payloads are inferred from the contract.
  void events.publish(reserved, { sku: 42 });
  // @ts-expect-error A number handler cannot handle stock reservations.
  events.subscribe(reserved, (value: number) => {
    void value;
  });
}
void useEvents;
