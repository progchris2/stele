# stele-events

An experimental Stele service for typed events within one application.

Define a contract with `event(name, parse)`, then pass the same contract object to
`LocalEvents.subscribe` and `LocalEvents.publish`. Await the publication to wait
for every registered handler in registration order. A handler can unsubscribe
with the function returned by `subscribe`. Membership changes take effect on
the next publication.

Each handler receives its own copy of the parsed data. Use finite JSON
primitives, dense arrays and plain objects with enumerable string data
properties. The service rejects cycles, accessors and shared memory.
Independent publications can run concurrently. If handlers fail, publication
rejects with an `AggregateError` containing their causes in registration order.
