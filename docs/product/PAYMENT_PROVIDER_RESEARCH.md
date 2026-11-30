# Payment provider research for no-show card guarantees (#83)

**Status:** research only, for tracker item **#83**, which supports booking creation **#82**. This page is not approval to implement. No provider account, API key, SDK or code change was made.
**Prepared:** 30 November 2026 by RFS-SEC (security implementation role). **Sources checked:** 30 November 2026. Every source in the [source list](#sources) was fetched on that date.
**Requirement context:** [Staff and booking chatbot workflow requirements](STAFF_AND_BOOKING_WORKFLOW_REQUIREMENTS.md#82-booking-creation-workflow-in-the-chatbot). The PM decided on 27 November 2026 that the card is saved at booking and charged later only for a no-show. It is not charged at booking.

Claims marked **Unverified** were not confirmed by an official source fetched in this run. Lines marked **RFS assessment** are this role's judgement, not a provider statement. Bracketed codes such as [S2] refer to the [source list](#sources).

## 1. Summary

- **Recommended provider:** **Stripe**.
- **Recommended pattern:** a Stripe-hosted **Checkout Session in `setup` mode** whose single-use link the chatbot hands to the guest. Later, an authorised staff action creates an **off-session PaymentIntent** for the no-show fee.
- **Why Stripe:**
  - It supports save-without-charge on a fully hosted page [S2][S3].
  - It documents the off-session charge and the authentication-failure path [S1][S2][S15].
  - It publishes no-monthly-fee UK pricing [S5] and states which SAQ applies to Checkout [S7].
  - It has official Python (Flask) and Node libraries [S10], and its webhook guide includes a Flask example [S9].
- **GoCardless is unsuitable:** it states that it does not accept card payments [G2].
- **Adyen** is technically capable [A2][A3], but its pricing is sales-led, with a minimum invoice that it does not publish [A6].
- **Square** supports card on file in the UK [Q1][Q2]. However, none of the Square pages fetched in this run shows a hosted page or link that saves a card without a payment.

## 2. Comparison

| Criterion | Stripe | Adyen | Square | GoCardless |
|---|---|---|---|---|
| **Save card without charging** | Yes. Checkout `mode=setup` will "Save payment details to charge your customers later" through the Setup Intents API [S2][S3]. | Yes. A zero-value authorisation (`amount.value` = 0) tokenises the card. Pay by Link shows "Confirm preauthorization" [A2]. Hosted Checkout supports the same zero-value check [A3]. | Yes, by SDK. Web Payments SDK `STORE` intent, then `CreateCard` [Q5]. Square runs a $0 verification [Q1]. **Unverified:** a Square-hosted save-only link. | **No.** "We do not accept credit card payments" [G2]. Direct Debit only [G1]. |
| **Later merchant-initiated off-session charge** | PaymentIntent with `off_session=true` and `confirm=true` [S2]. Stripe flags these as merchant-initiated transactions (MITs) [S4]. | Token payments where the shopper is not present use `/payments` [A1]. `recurringProcessingModel=UnscheduledCardOnFile` is required on the link [A2]. | `CreatePayment` with the card-on-file ID and no verification token is treated as seller-initiated. "chargeback liability stays with the seller" [Q4]. | Not applicable (no cards). |
| **PCI DSS scope with hosted page or link** | Stripe says Checkout and Elements host card inputs in Stripe-served iframes, so **SAQ A** applies; its own card form via Stripe.js v2 needs SAQ A-EP; direct API needs SAQ D [S7]. **Unverified:** SAQ type for Payment Links [S7]. | Hosted Checkout "qualifies you for the simplest form of PCI validation" (SAQ A) [A3]. SAQ A requires all payment page elements to come from a compliant provider [A4]. Adyen says integration "does not completely eliminate your PCI scope" [A5]. **Unverified:** Pay by Link SAQ type. | **Unverified:** Square's SAQ statement for the Web Payments SDK was not found in the fetched pages. | Not applicable. |
| **UK/EU SCA for MIT charges** | Authenticate once when saving, then flag off-session. "Exemptions aren't guaranteed, and off-session payments might still require authentication by the bank" [S4]. | **Unverified:** Adyen's MIT exemption handling was not on the fetched pages. | 3DS applies under UK/EEA SCA. UK banks have required SCA "since March 14, 2022" [Q4]. Seller-initiated card-on-file payments skip 3DS [Q4]. | Not applicable. |
| **UK availability and small-restaurant onboarding** | UK is listed. "no contracts or banking details required" to start [S11]. **Unverified:** KYC documents. | No setup or monthly fees, but a minimum invoice that depends on industry; contact sales [A6]. **RFS assessment:** heavier onboarding for one small restaurant. | UK supported for Visa, Mastercard and Amex card on file [Q2]. **Unverified:** onboarding steps. | UK Direct Debit provider [G1], but no card acceptance [G2]. |
| **Published UK fees** | Standard UK cards 1.5% + 20p; EEA 2.5% + 20p; international 3.15% + 20p; dispute £20; no monthly fee; Checkout included [S5]. | $0.13 + Interchange++ + 0.60% for Visa/Mastercard (global page, USD) [A6]. | Online 1.4% + 25p (UK cards); **card on file 2.5%**, plus 1.5% for non-UK cards [Q3]. | 1% + 20p (capped at £4) on Standard, ex VAT [G1]. Not applicable to cards. |
| **Test/sandbox mode** | Sandboxes and test keys. Test cards for "Authenticate unless set up" (4000002500003155) and "Always authenticate" (4000002760003184) [S8]. | Test Customer Area with test API and client keys [A7]. | Free Sandbox with test cards [Q6]. The Sandbox treats card-on-file as buyer-initiated by default [Q4]. | Not assessed. |
| **Next.js and Flask effort** | Official `stripe-python` and `stripe-node`, plus React Stripe.js [S10]. The webhook guide includes a Flask handler [S9]. A hosted link needs no payment script in RFS. **RFS assessment:** low. | Server libraries are published to PyPI and npm, but the fetched page did not name them [A8]. **RFS assessment:** medium, because of sales onboarding. | **RFS assessment:** medium to high. Without a hosted save-only page, RFS must host the SDK card form and its own billing-address form [Q1]. | Not applicable. |

**Fee example (RFS assessment, from [S5] and [Q3]):** a £40 no-show fee on a standard UK card costs about £0.80 (1.5% + 20p) on Stripe. Square's card-on-file rate gives £1.00 (2.5%). Disputed charges add Stripe's £20 dispute fee [S5].

## 3. Regulatory basis

- **SAQ A test (PCI SSC):** "The entirety of all payment pages delivered to the consumer's browser originates directly from a third-party PCI DSS validated service provider(s)". Also: "If any element of a payment page originates from the merchant's website, the implementation is not eligible for SAQ A" [P1]. The script-attack criterion applies to pages that embed a provider form. It does not apply where the merchant redirects to the provider [P2].
- **MIT out of SCA scope (EBA, EU):** payee-only transactions "are therefore not subject to strong customer authentication (SCA)". However, "the setting up of such a mandate is subject to strong customer authentication" [E1].
- **Reservation guarantees (EBA, EU):** a separate Q&A covers no-show fees and card details taken "as a guarantee at the time of making a reservation". There, SCA "would need to be applied when providing the mandate" [E2].
- **UK position:** the FCA page confirms SCA has applied since 14 September 2019 under the Payment Services Regulations 2017 and the SCA-RTS [F1].
  - **Unverified:** the fetched FCA page does not discuss merchant-initiated transactions.
  - The EBA Q&As are EU texts. A legal or acquirer check should confirm their UK equivalent before go-live.

## 4. Recommended integration pattern (Stripe)

**Rule:** card data is never typed into chat, never stored in RFS and never sent to the AI model. RFS stores only Stripe IDs and status.

1. **Booking draft:** the chatbot collects the non-card fields from #82. The Flask API creates the booking with status `awaiting_card`. Existing `manage_bookings` and atomic booking rules still apply.
2. **Create the session server-side:** Flask creates a Checkout Session [S3] with these settings:
   - `mode=setup` and `currency=gbp`. In setup mode, currency is required only when `allowed_payment_method_types` is not set [S3].
   - `ui_mode=hosted_page` (Stripe-hosted).
   - `client_reference_id` set to the RFS booking ID, with no personal data.
   - A short `expires_at`. The allowed range is 30 minutes to 24 hours, and the default is 24 hours.
   - `custom_text` showing the no-show terms.
   - `setup_intent_data` accepts only `description`, `metadata` and `on_behalf_of` [S3], so Checkout cannot set the SetupIntent `usage`. **Unverified:** the `usage` value Checkout applies by default. No fetched source states it. **RFS assessment:** before build, confirm in a sandbox that a card saved through Checkout can be charged off-session [S2][S8].
   - Flask records the returned Checkout Session ID (`cs_…`) against the booking, which stays `awaiting_card`.
3. **Hand over the link:** the chatbot shows the guest the session `url` as a server-rendered "Add card securely" button.
   - The model's tool result contains only `card_link_issued: true` and the booking reference.
   - The URL is a bearer link, so it stays out of model context and logs. **RFS assessment.**
4. **Guest enters the card on Stripe:** card entry and any 3DS challenge happen on `checkout.stripe.com`. Saving with authentication satisfies the mandate-SCA requirement [S4][E1][E2].
5. **Confirm by webhook:** Flask receives `checkout.session.completed` and checks the Stripe signature on the raw body, rejecting stale timestamps [S9]. It acts only when the event's session ID matches the `cs_…` ID that RFS issued for a booking still in `awaiting_card`; any other event is logged without personal data and ignored. **RFS assessment.** It then retrieves the SetupIntent and stores only these values: `customer` (`cus_…`), `payment_method` (`pm_…`), `setup_intent` (`seti_…`), status, and the consent timestamp and terms version. It may also store card brand, last four digits and expiry, which Stripe says are outside PCI scope [S6]. The booking moves to `confirmed`.
6. **No-show charge:** an authorised staff user triggers it. Who may do this is a PM decision. Flask creates a PaymentIntent with `off_session=true` and `confirm=true` [S2], using an idempotency key derived from the booking ID. The idempotency key only protects a retried request. RFS booking state is what prevents a second no-show charge: Flask charges only a `confirmed` booking with no recorded no-show charge, and atomically marks the charge as started before calling Stripe. **RFS assessment.**
7. **Failure path:** if the charge fails, the request returns HTTP 402 and the PaymentIntent moves to `requires_payment_method` [S2]. For `authentication_required`, Stripe advises that "you might need to ask the customer to retry" [S15]. RFS emails the guest a new Stripe-hosted Checkout `payment` session [S2] and never retries silently in a loop.
8. **Retention:** after the no-show window closes, or when the booking is cancelled in time, RFS detaches the payment method. "Detachment is permanent and irreversible" [S12]. RFS then clears the stored IDs according to the retention policy [I1].

**Chat safety control (RFS assessment):** add a server-side filter that detects card-number-like digit runs (for example, by Luhn check) in guest messages. It should redact them before the text reaches the model, transcript storage or logs, then reply with the secure-link instruction.

## 5. Risks

| Risk | Evidence | Mitigation (RFS assessment unless cited) |
|---|---|---|
| **Chargebacks and disputes** | A dispute "immediately reverses the payment", and Stripe debits the amount plus the dispute fee [S13]. Dispute fee £20 [S5]. Liability shift applies only to 3DS-authenticated payments, not exempted ones [S4]. | Store consent evidence (terms text version, timestamp, booking details). Send a clear booking confirmation and reminder. Keep charges proportionate. |
| **Consent wording** | Terms must cover permission to charge, timing and frequency, and how the amount is set. "keep a record of your customer's written agreement" [S1]. Stripe gives mandate wording [S4]. | The PM approves the wording. It is shown in chat before the link and on Checkout via `custom_text` [S3]. Record the version accepted. |
| **Card expiry or replacement** | Stripe automatically attempts card updates, but "International support varies from country to country" [S14]. `expired_card` decline [S15]. | Listen for `payment_method.automatically_updated` [S14]. Treat expiry before the booking date as a failure that needs guest action. |
| **Failed off-session charge needs re-authentication** | "Exemptions aren't guaranteed" [S4]. `authentication_required` handling [S15]. Test card 4000002760003184 [S8]. | Use the failure path in step 7. Show staff the outcome; never auto-retry. |
| **Webhook security** | Verify `Stripe-Signature` on the raw body. The default tolerance is 5 minutes; never use 0. Track event IDs for duplicates; ordering is not guaranteed. Roll secrets periodically [S9]. | Keep the secret in server environment variables only. Use an idempotent handler. Allowlist Stripe IP addresses [S6][S9]. |
| **Data retention and minimisation** | UK GDPR storage limitation: keep data "for no longer than is necessary" [I1]. | Pass only the booking reference to Stripe metadata. Detach the payment method after the window [S12]. Agree retention periods with the PM. |
| **Payment link leakage** | Session URL is a bearer link. Expiry range 30 minutes to 24 hours [S3]. | Use short expiry and keep the URL out of model context and logs. Regenerate on request. |
| **Misuse of the charge action** | No provider control. RFS authorisation matters. | Use a server-enforced permission, audit log, single charge per booking and an amount cap from policy. |

## 6. Open PM policy questions

1. **No-show definition:** how late counts as a no-show, and is a partial party a no-show?
2. **Charge amount:** a fixed fee per booking or per guest, and is there a maximum?
3. **Cancellation window:** how many hours before the booking a guest may cancel free of charge.
4. **Who may trigger the charge:** which role or permission does this, whether a second approval is needed, and whether the system ever charges automatically.
5. **Re-authentication:** if a charge needs guest action, does RFS email a payment link, or does staff waive the fee?
6. **Retention:** how long Stripe IDs and consent records are kept after the booking.
7. **Consent wording:** the PM must approve the exact text, ideally with legal input.
8. **Acquirer and QSA confirmation:** confirm the final SAQ type and the UK MIT treatment before live use.

## 7. Gaps in this research

- No provider account was opened, so KYC and onboarding requirements are **Unverified** for all providers.
- Adyen's minimum invoice amount and MIT exemption handling, and its Python/Node library names, are **Unverified** [A6][A8].
- Square's SAQ type for the Web Payments SDK, and any hosted save-only link, are **Unverified**.
- The FCA's UK treatment of merchant-initiated transactions was not found on the fetched FCA page [F1]. The EBA texts are EU sources [E1][E2].
- The SAQ type for Stripe Payment Links is **Unverified** [S7]. The recommendation therefore uses Checkout Sessions, not Payment Links.

## Sources

All sources were fetched on 30 November 2026.

**Stripe**
- [S1] [Stripe: Save a payment method without a payment](https://docs.stripe.com/payments/save-and-reuse)
- [S2] [Stripe: Checkout set up future payments (hosted page)](https://docs.stripe.com/payments/checkout/save-and-reuse.md?payment-ui=stripe-hosted)
- [S3] [Stripe API: Create a Checkout Session](https://docs.stripe.com/api/checkout/sessions/create)
- [S4] [Stripe: Strong Customer Authentication readiness](https://docs.stripe.com/strong-customer-authentication)
- [S5] [Stripe UK pricing](https://stripe.com/gb/pricing)
- [S6] [Stripe: Integration security guide](https://docs.stripe.com/security/guide)
- [S7] [Stripe: PCI compliance guide](https://stripe.com/guides/pci-compliance)
- [S8] [Stripe: Testing](https://docs.stripe.com/testing)
- [S9] [Stripe: Webhooks](https://docs.stripe.com/webhooks)
- [S10] [Stripe: SDKs and libraries](https://docs.stripe.com/libraries)
- [S11] [Stripe: Global availability](https://stripe.com/gb/global)
- [S12] [Stripe API: Detach a PaymentMethod](https://docs.stripe.com/api/payment_methods/detach)
- [S13] [Stripe: Disputes](https://docs.stripe.com/disputes)
- [S14] [Stripe: How cards work, automatic card updates](https://docs.stripe.com/payments/cards/overview)
- [S15] [Stripe: Decline codes](https://docs.stripe.com/declines/codes)

**Adyen**
- [A1] [Adyen: Tokenization](https://docs.adyen.com/online-payments/tokenization)
- [A2] [Adyen: Pay by Link through the API](https://docs.adyen.com/unified-commerce/pay-by-link/create-payment-links/api)
- [A3] [Adyen: Hosted Checkout tokenization](https://docs.adyen.com/standard/integration/hosted-checkout/tokenization)
- [A4] [Adyen: SAQ A eligibility](https://docs.adyen.com/development-resources/pci-dss-compliance-guide/saq-a-eligibility)
- [A5] [Adyen: PCI DSS compliance guide](https://docs.adyen.com/development-resources/pci-dss-compliance-guide)
- [A6] [Adyen: Pricing](https://www.adyen.com/pricing)
- [A7] [Adyen: Testing](https://docs.adyen.com/development-resources/testing)
- [A8] [Adyen: Libraries](https://docs.adyen.com/development-resources/libraries)

**Square**
- [Q1] [Square: Cards API overview](https://developer.squareup.com/docs/cards-api/overview)
- [Q2] [Square: Payment card support by country](https://developer.squareup.com/docs/payment-card-support-by-country)
- [Q3] [Square UK: Our fees](https://squareup.com/gb/en/payments/our-fees)
- [Q4] [Square: Strong Customer Authentication overview](https://developer.squareup.com/docs/sca-overview)
- [Q5] [Square: Store a card on file with SCA](https://developer.squareup.com/docs/web-payments/sca-add-card)
- [Q6] [Square: Sandbox overview](https://developer.squareup.com/docs/devtools/sandbox/overview)

**GoCardless**
- [G1] [GoCardless: Pricing](https://gocardless.com/pricing/)
- [G2] [GoCardless support: Credit card payments](https://support.gocardless.com/hc/en-us/articles/18170477922204-Credit-card-payments)

**Regulators and standards bodies**
- [P1] [PCI SSC FAQ 1292: Direct Post vs iFrame and URL redirect](https://www.pcisecuritystandards.org/faqs/1292/)
- [P2] [PCI SSC FAQ 1588: SAQ A eligibility criteria for scripts](https://www.pcisecuritystandards.org/faqs/1588)
- [E1] [EBA Q&A 2018_4031: SCA and card payments initiated by the payee only](https://www.eba.europa.eu/single-rule-book-qa/qna/view/publicId/2018_4031)
- [E2] [EBA Q&A 2019_4792: MIT exemption for hotel transactions](https://www.eba.europa.eu/single-rule-book-qa/qna/view/publicId/2019_4792)
- [F1] [FCA: Strong customer authentication](https://www.fca.org.uk/firms/strong-customer-authentication)
- [I1] [ICO: Storage limitation principle](https://ico.org.uk/for-organisations/uk-gdpr-guidance-and-resources/data-protection-principles/a-guide-to-the-data-protection-principles/storage-limitation/)
