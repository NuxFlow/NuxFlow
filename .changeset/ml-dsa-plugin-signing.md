---
"@nuxflow/cli": major
"@nuxflow/app": minor
---

feat(security): sign plugins and the starter catalog with ML-DSA-87 instead of Ed25519

The NSA's post-quantum advisory (December 2026) lists EdDSA among the algorithms to move off, so plugin packages and the starter-site catalog are now signed with ML-DSA-87 (FIPS 204), the strongest setting of the US post-quantum signature standard. Ed25519 keys and signatures are refused.

Plugin authors: run `nuxflow plugin keygen --yes`, then build and deploy again. A site that already has the plugin needs a super admin to reset its trust record, because the publisher key changed.
