# shared

Code used by more than one deployable part of the system.

| File | Used by |
|---|---|
| `utilities/tallyXml.js` | the backend (Tally postings, item import, unit matching) and the Tally Bridge (packaged as `shared/tallyXml.js` inside the bridge) |

Only code that really runs in two places belongs here. Constants, plan and
module ids and validation stay with their single owner: `backend/src/config`
and `backend/src/validators` on the server, `frontend/src/utils` on the
screens. The empty `constants/`, `types/` and `schemas/` placeholders from
Stage 0 were removed in Stage 11 because nothing ever needed them.
