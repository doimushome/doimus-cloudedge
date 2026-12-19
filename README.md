# doimus-cloudedge

Doimus native plugin for CloudEdge/Meari SDK security cameras.

## Setup

1. Install plugin: `POST /api/v1/plugins/install` with `"package": "doimushome/doimus-cloudedge", "source": "github", "native": true`
2. Sign in with your CloudEdge/Meari account; credentials are stored encrypted by your Doimus hub.

## Config

| Field | Required | Default | Description |
|---|---|---|---|
| `email` | Yes | - | Account email used with the CloudEdge app |
| `password` | Yes | - | Account password |
| `region` | Yes | `eu` | Region: `eu`, `us`, `cn`, or `ot` |
| `pollInterval` | No | `30` | Device status polling interval in seconds (5-300) |
| `pushSwitches` | No | `[]` | Array of device push notification controls |

## Devices

Auto-discovers all cameras linked to your account:

| Capability | Description |
|---|---|
| `online` | `true` when camera is online |
| `battery` | Battery percentage (0-100) |
| `battery_low` | `true` when battery < 20% |
| `on` | Push notification toggle (if pushSwitches configured) |

## License

MIT — see [LICENSE.md](./LICENSE.md).
