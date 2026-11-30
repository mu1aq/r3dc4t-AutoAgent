# Probe: is this surface dead, or did I never reach it?

Run this before recording any negative, and before abandoning any surface.

## The four questions

1. **What exactly did I send, and did it arrive?**
   Evidence that it arrived: a response that varies with the input. Evidence that
   it did not: identical output regardless of what you change.

2. **Did the response come from the mechanism I am testing, or from something in
   front of it?** A proxy, WAF, load balancer or error page answering for the
   service means your hypothesis was never evaluated.

3. **Would a positive result have looked different from this?**
   If a success and this failure would produce the same observable output, the
   test cannot discriminate and its result means nothing. Design a test where the
   two outcomes are visibly different, then re-run.

4. **Have I varied the thing I think is wrong — or only re-sent it?**
   Three identical retries are one data point, not three.

## Discriminating a "closed" surface

Pick the variant that distinguishes the possibilities, then observe the delta:

- A control that *must* fail (a definitely-wrong credential, a definitely-absent
  path). If it fails identically to your real attempt, you learned nothing.
- A control that *must* succeed (a known-good credential, a known-present path).
  If it also fails, your transport or tooling is the problem.
- A timing comparison, when the content is identical but the processing differs.
- A different protocol or port to the same service — one path may be filtered
  while another is not.

## Outcome

- Mechanism answered, answer is no → record the negative, with depth and confidence.
- Mechanism never answered, after several *materially different* attempts → park
  the vector as **untestable** and name the capability you are missing (a
  credential, a route, a tool, a foothold). Parked is not refuted; it comes back
  the moment that capability arrives.
