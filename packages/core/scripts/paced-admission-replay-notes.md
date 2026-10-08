# Current burst policy characterization (not a production fix)

This isolated callback-kernel replay is not the actual driver execution path.
The reviewed reference is `performance-confirmation-driver-r5.ts:156–167`:
a fixed due-time snapshot, synchronous consume-once decisions, phase-end check
before pending-operation cap, then a yield. Pending membership follows launch
and asynchronous operation-finally cleanup (`:86–108`). No source parsing or
code-text assertion is used; future driver changes require reviewing this model.

R5 configuration declares absolute 400/s offers (2.5 ms spacing), cap 8,
no queue/retry, and all-offered accounting. In the retained compressed evidence,
trial 2 restored request 3636 launched at 54090.972750 ms and completed at
54111.350375 ms. Requests 3637–3643 (scheduled 54092.5–54107.5 ms) launched at
54110.822458–54110.913708 ms before that completion; request 3644 (scheduled
54110 ms) dropped with capOverflow. This is consistent with one earlier pending
operation plus seven catch-up admissions. The approximately 19.85 ms launch gap
is an observation, not proof of OS scheduling, GC, server regression, or the
exact instant a callback became ready. The normalized test uses 0 and 20 ms,
not a claim to reproduce those timestamps or the Bun event loop.

A ready microtask cannot complete during the synchronous pass. Draining it
before catch-up makes eight slots available; a larger due batch still drops
excess offers, never queues them, and never exceeds cap. Drops remain in the
success denominator: the nine-offer test gives 8/9, and adding 7991 other
successful offers algebraically gives R5's 7999/8000, not 7999/7999.

## Decision and proposed future instrumentation (documentation only)

| Decision | Timestamp fields to record in a future protocol | Pending counts to record | Interpretation |
|---|---|---|---|
| Each launch / capOverflow / overdueAtPhaseEnd | Driver-local monotonic scheduled time, pass-entry/due cutoff, decision time, launch time, operation completion time, pending-delete callback time, previous yield/resume time; pass ID and request ID | Before decision, immediately after launch/drop, before/after pending deletion | Establish callback/admission ordering and distinguish due backlog from occupancy; do not infer callback readiness from completion timestamps alone |

No instrumentation has been added to the frozen driver. The current declared
policy intentionally permits catch-up bursts and cap drops; this trace is a
faithful characterization of that policy, not sufficient evidence that the
policy is the desired next-calibration workload or that a bug exists. Clarify
burst/callback-order requirements before any future separately frozen
calibration. R5 remains fail; no SLO, threshold, acceptance decision, evidence,
or frozen source/configuration is changed. No campaign rerun is needed here.
