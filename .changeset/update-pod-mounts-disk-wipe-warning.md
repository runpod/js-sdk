---
'@runpod/typescript-api-sdk': patch
---

`updatePod`'s description, `UpdatePodMounts`, and the `disk` field now state explicitly that any `mounts` change (mounting, moving, or unmounting a volume) restarts the pod's container immediately, wiping its ephemeral container disk with no confirmation step. Previously this was undocumented: only the unrelated fact that `disk` is "wiped on restart" was stated, with no mention that a mount change is itself a restart. Docs-only change, no schema shape or type change.
