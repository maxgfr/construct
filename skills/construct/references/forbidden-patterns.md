# Wordings that do not survive review

`check` finds some of them and warns. The reviewer looks for the rest.

| In a `then` | Why | Write |
|---|---|---|
| handled gracefully, correctly, as expected, as appropriate, as needed | nothing to observe, or a decision left to the builder | what exists, where, with which value |
| an error is shown | which one, to whom, and what became of the data? | the reason shown, what is not stored, what the user can do |
| the action succeeds and… | not a result | the result |
| fast, scalable, efficient | no limit | a number, a unit, a load |
| secure, reliable, robust, intuitive, simple | a category | the threat handled, the availability, the task and its time |
| etc., and so on | the builder guesses | the full list, or the rule that decides |
| should ideally, where possible | not a requirement | must, should, could, or out of scope |

- **Requirement**: one capability each, with its actor. No technology ("use a Redis queue" is a decision) and no performance (that is a non-functional target).
- **Target**: one the product can fail. "99% of requests succeed" says nothing without a load and a period.
- **Decision**: an alternative that was really considered, and a cost. A citation must bear on the decision: a vendor's marketing page does not prove a technical claim, and one excerpt cannot support two opposite claims.
