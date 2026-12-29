# ADR 0016: Translation phrasebook

Account-unlinked storage below is superseded by ADR 0017 for public release.

Every translation was discarded after its response, so Kora paid for the same
phrase again for each traveller and kept no record of how it translated. The
product owner wants every translation kept, attributed to its surface, languages
and model, reused for faster answers, and grown into Kora's own corpus.

Production served about ten conversation turns in the week to 20 October 2026.
Planning envelope for public release: 20 stored translations/s at peak and
5 lookups/s; median source under 100 characters, maximum 5,000. A stored variant
costs about 1 KB with indexes, so one million variants use about 1 GB of the
cluster's 30 GiB. Plan partitioning or archival before five million rows.

Store one row per distinct surface, source language, target language, prompt
version, model, normalised source and translation in the Kora database. A
repeat increments `uses` and `last_seen`; a different answer for the same source
is a separate variant, so the most-used variant is the settled translation.
Surfaces are `talk` (spoken and typed turns), `text` and `sign` (photo lines).
Same-language turns, empty results, recent context, audio and images are never
stored, and no row references a customer. An entry is skipped when any field
looks like a card, phone or account number (nine or more digits, allowing
spaces, dots, dashes, slashes, brackets and plus) or an email address.

Lambda may freeze detached tasks immediately after responding. Await each
write batch for up to 250 ms, with at most two batches per process. Saturation,
timeout or database failure leaves the translation available. Lookups run
after an in-memory miss once the source is known, within the configured lookup
budget, otherwise the model answers. PHRASEBOOK_RECALL_MS defaults to 150 ms
and accepts 1 to 150 ms. Production Terraform sets 100 ms for the API.

A traveller can reuse their own eligible text answer after the first successful
write. Other travellers still need a variant used at least three times with
a remaining ownership link. Select the most-used eligible variant for the
current model and prompt version. Skip flagged variants. Matching preserves
case, punctuation and numbers because a similar phrase can reverse a request
or change a price. No vector search or separate embedding call is needed.

Each API process caches successful source detections by traveller and trimmed
input for 30 minutes, independently of the target. Manual selections never
populate this cache. An automatic request after a restart still needs detection.
Resolved text translations and typed turns have separate 30-minute caches.
Each cache holds at most 2,048 answers. Identical in-flight misses wait for
the first successful answer. Failure or cancellation lets a waiter try again.
Recordings and turns with prepared playback bypass this reuse.
A faster answer still shows that a phrase was
translated before, but never by whom. Spoken turns always run recognition, context review and any
requested playback afresh. Only the translation and pronunciation can be
reused for a confident, unchanged transcript in the same direction. Look in
the traveller's 30-minute memory cache first, then their own matching Talk
contributions for this model and prompt version. Never share spoken answers
across accounts. A rejected candidate bypasses both caches in this worker
until a fresh answer succeeds or the cache entry expires. Bump the prompt
version whenever a translation prompt changes.

The runtime role may select, insert and update, but not delete or alter, the
table. No endpoint lists the phrasebook; a traveller only receives the answer to
the exact text they sent. Analysis and exports use the database owner role
under the existing CNPG access controls.

Free text can still name people or places, and an unlinked row cannot be found
for an account-deletion request. The privacy policy says both; store data-safety
declarations must be updated before release. Production migration needs
explicit approval and runs through the existing pre-rollout migration job.

Rejected: an append-only event per translation linked to the customer, which
grows with every request and ties content to accounts; Valkey or memory only,
which does not persist; and a separate service, which would share this data
owner and failure domain. Rollback reverts the API image; the additive table is
kept, and dropping it erases the corpus and needs separate approval.
