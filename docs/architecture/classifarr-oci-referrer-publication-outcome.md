# OCI referrer publication outcome

The December 4, 2026 run used Zot 2.1.23 for native discovery and
Distribution 3.1.2 for the compatibility tag. ORAS independently
discovered the exact proof in both modes.
[Design and tradeoffs](classifarr-oci-referrer-publication-design.md)
[Pinned Zot package](https://github.com/project-zot/zot/pkgs/container/zot-linux-amd64)

| Check | Observed result |
| --- | --- |
| Native discovery | An empty native response was authoritative. After attestation publication, the exact proof was discoverable and `latest` settled without a compatibility index write. |
| Compatibility publication | A separately signed request updated the subject's index, preserved an existing proof descriptor and settled after exact readback. Swapping the enrolled repositories earned no write. |
| Lost response | Distribution accepted the index PUT and ORAS could see the proof. The worker lost the acknowledgement and held the effect across a fresh process. No receipt, retry PUT or `latest` write followed on that repository. |
| Prerequisites and drift | A missing index receipt blocked promotion. Removing the proof from a settled index blocked a fresh promotion check. An unexpected prior index blocked the index update before dispatch. |
| Response integrity | Filtered, paginated, forbidden and failed native responses never selected the compatibility tag. An inexact tag digest and duplicate or conflicting descriptors were refused. |

The referrers integration requires the pinned Zot image in the local Docker
daemon alongside the [existing Distribution and ORAS fixtures](classifarr-single-target-registry-rehearsal-outcome.md).
The fixture removes its loopback containers and temporary storage after
testing. These observations cover the pinned local registries.

The receipt gate passed 156 Node checks and six Python checks. The two
referrer integrations, the single-target registry regression, and nine
staging-copy regressions passed.

```text
docker pull ghcr.io/project-zot/zot-linux-amd64@sha256:b68f727fe35c1eb45b2ae91519dfb0e33192d69b5104882c3e7809b7146c4a02
npm run test:local:single-target-referrers
npm run test:tooling:release-receipts
```

## Next step

Qualify reconciliation of a held compatibility index separately. Verify
that the exact writer has stopped and its request has drained. Require
independent index and proof readback plus a durable reconciliation record
before considering promotion.
