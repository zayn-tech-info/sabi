// The WhatsApp template used for price alerts when the user's 24-hour window is closed.
// Meta must approve it before it can be sent (POST /admin/smoke/template submits it).

export const ALERT_TEMPLATE_NAME = "sabi_price_alert";
/** The same code is used to create and to send it. */
export const ALERT_TEMPLATE_LANGUAGE = "en";
export const ALERT_TEMPLATE_BODY =
  "Sabi price alert: {{1}} is now {{2}}. Reply to this message to see more.";

/** The request body for POST /{WABA_ID}/message_templates. */
export function alertTemplateRequest(): Record<string, unknown> {
  return {
    name: ALERT_TEMPLATE_NAME,
    language: ALERT_TEMPLATE_LANGUAGE,
    category: "UTILITY",
    parameter_format: "positional",
    components: [
      {
        type: "BODY",
        text: ALERT_TEMPLATE_BODY,
        example: { body_text: [["SOL", "₦300,000"]] },
      },
    ],
  };
}

/** The template's text with the blanks filled, as stored in the chat history. */
export function alertTemplateText(symbol: string, priceNgn: string): string {
  return ALERT_TEMPLATE_BODY.replace("{{1}}", symbol).replace("{{2}}", priceNgn);
}
