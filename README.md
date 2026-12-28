# mock-payment-gateway

[![CI](https://github.com/neerajroshan6/mock-payment-gateway/actions/workflows/ci.yml/badge.svg)](https://github.com/neerajroshan6/mock-payment-gateway/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/mock-payment-gateway)](https://www.npmjs.com/package/mock-payment-gateway) [![license](https://img.shields.io/npm/l/mock-payment-gateway)](https://github.com/neerajroshan6/mock-payment-gateway/blob/main/LICENSE) [![node](https://img.shields.io/node/v/mock-payment-gateway)](https://www.npmjs.com/package/mock-payment-gateway) [![GitHub](https://img.shields.io/badge/GitHub-neerajroshan6%2Fmock--payment--gateway-181717?logo=github)](https://github.com/neerajroshan6/mock-payment-gateway)

A local stand-in for Razorpay and Paytm. It creates orders, simulates payments that succeed, fail or stay pending, and fires correctly signed webhooks at your app, so you can test end to end with no sandbox keys and no network. It has no runtime dependencies.

The mock mirrors the endpoints and signing schemes a typical integration uses. It is not a full copy of either API, so run against the real sandbox before release.

```sh
npm install -D mock-payment-gateway
MOCK_RAZORPAY_WEBHOOK_URL=http://127.0.0.1:3000/webhooks/razorpay \
MOCK_PAYTM_WEBHOOK_URL=http://127.0.0.1:3000/webhooks/paytm \
npx mock-gateway
# mock gateway listening on http://127.0.0.1:4010
```

Point your app's Razorpay and Paytm base URLs at the mock, and use the mock credentials below.

## Credentials

All of these are fake and work only against this mock. Override any of them with environment variables.

| Variable | Default |
|---|---|
| `MOCK_GATEWAY_HOST` / `MOCK_GATEWAY_PORT` | `127.0.0.1` / `4010` |
| `MOCK_RAZORPAY_KEY_ID` / `MOCK_RAZORPAY_KEY_SECRET` | `rzp_test_mock000000000` / `mock_key_secret` |
| `MOCK_RAZORPAY_WEBHOOK_SECRET` | `mock_webhook_secret` |
| `MOCK_PAYTM_MID` / `MOCK_PAYTM_MERCHANT_KEY` | `MOCKMID00000000000` / `mockmerchantkey1` (16 bytes) |
| `MOCK_RAZORPAY_WEBHOOK_URL` / `MOCK_PAYTM_WEBHOOK_URL` | unset; webhooks are skipped until set |

Safety rails:

- The mock refuses to start when the Razorpay key id starts with `rzp_live_`.
- It binds only to loopback unless `MOCK_GATEWAY_ALLOW_REMOTE=1` is set.
- Request bodies are capped at 1 MB.

## Razorpay

| Endpoint | Behaviour |
|---|---|
| `POST /v1/orders` (Basic auth) | Creates an order with `status: created`. `amount` is an integer of at least 100 paise. |
| `GET /v1/orders/:id`, `GET /v1/orders/:id/payments`, `GET /v1/payments/:id` (Basic auth) | Reads state. |
| `POST /mock/razorpay/orders/:id/pay` | Simulates the payer. Body: `{ outcome?: "captured" \| "failed", method?, deliveries?, concurrent? }`. |

The pay endpoint returns `checkout`, which is what Razorpay Checkout's handler would receive. On success that is `razorpay_payment_id`, `razorpay_order_id` and `razorpay_signature`, with the signature computed as hex HMAC-SHA256(`order_id|payment_id`, key secret). It then fires `payment.captured` and `order.paid`, or `payment.failed`. Each webhook carries `X-Razorpay-Signature` (hex HMAC-SHA256 of the body with the webhook secret) and `X-Razorpay-Event-Id`.

## Paytm

| Endpoint | Behaviour |
|---|---|
| `POST /theia/api/v1/initiateTransaction?mid&orderId` | Checks `head.signature` and returns a signed response with a `txnToken`. |
| `POST /v3/order/status` | Checks the signature and returns signed transaction status. |
| `POST /mock/paytm/orders/:orderId/pay` | Body: `{ outcome?: "TXN_SUCCESS" \| "TXN_FAILURE" \| "PENDING", deliveries?, concurrent? }`. Fires a form-encoded callback with `CHECKSUMHASH`. |

A request signature is accepted over the exact `body` text when `head` comes first, or over `JSON.stringify(body)`. Signature failures return HTTP 200 with `resultCode: "2005"`, as Paytm does.

## Testing duplicate webhooks

- `deliveries: n` (max 20) sends the identical webhook `n` times: same bytes, same signature, same event id.
- `concurrent: true` sends those copies in parallel, which is the race a dedupe layer has to win.
- `POST /mock/webhooks/:id/redeliver` resends a recorded delivery byte for byte.
- `GET /mock/webhooks` lists every delivery and the status code of each attempt.
- `POST /mock/reset` clears all state.

There are no automatic retries, so every run is deterministic.

## In tests

```ts
import { createMockGateway } from "mock-payment-gateway";

const gw = createMockGateway({ port: 0, razorpay: { webhookUrl: `${appUrl}/webhooks/razorpay` } });
const base = await gw.listen(); // e.g. http://127.0.0.1:53121
// ... drive your app against `base`, inspect gw.webhooks.deliveries ...
await gw.close();
```

`paytmSign`, `paytmVerify` and `paytmParamString` are exported for building Paytm requests in tests.

## Not covered

Refunds, settlements, payouts, Razorpay subscriptions and payment links, Paytm refunds and the Paytm JS Checkout UI. The canned payer data (`payer@example.com`, `+919999999999`) is synthetic.

## Releasing

Releases run from GitHub Actions with [changesets](https://github.com/changesets/changesets) and npm trusted publishing. Nobody publishes from a laptop, and there is no npm token in the repo.

1. With your change, run `npx changeset`, pick patch, minor or major, describe the change, and commit the generated file.
2. On push to `main`, the Release workflow opens or updates a "chore: version packages" PR with the version bump and CHANGELOG entry.
3. Merging that PR publishes to npm with provenance and creates a GitHub release.

## License

MIT
