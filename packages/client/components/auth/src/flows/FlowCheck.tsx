import { Show } from "solid-js";

import { Trans, useLingui } from "@lingui/solid/macro";

import { useClientLifecycle } from "@revolt/client";
import { useInstance } from "@revolt/instance";
import { useModals } from "@revolt/modal";
import { A, useNavigate } from "@revolt/routing";
import { Button, Row, Symbol, TextField } from "@revolt/ui";

import { FlowTitle } from "./Flow";
import { Form } from "./Form";
import { MailProvider } from "./MailProvider";

/**
 * Keep track of email within the same session
 */
let email = "postmaster@revolt.wtf";

/**
 * What the email we just sent is for: sign-up verification sends a 6-digit
 * code that is typed in here; password reset still sends a link
 */
let kind: "verify" | "reset" = "verify";

/**
 * Persist email information temporarily
 */
export function setFlowCheckEmail(e: string, k: "verify" | "reset" = "verify") {
  email = e;
  kind = k;
}

/**
 * Flow to tell the user to check their email
 */
export default function FlowCheck() {
  const { t } = useLingui();
  const navigate = useNavigate();
  const modals = useModals();
  const instance = useInstance();
  const { login } = useClientLifecycle();

  /**
   * Verify the sign-up code and log straight in
   * @param data Form Data
   */
  async function verify(data: FormData) {
    const code = String(data.get("code") ?? "").replace(/\D/g, "");

    // not in the API typings yet (fork only), so call it directly
    const res = await fetch(`${instance.apiUrl}/auth/account/verify_code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, code }),
    });

    const body = (await res.json().catch(() => null)) as {
      type?: string;
      attempts_left?: number;
      ticket?: { token: string };
    } | null;

    if (res.ok && body?.ticket) {
      await login({ mfa_ticket: body.ticket.token }, modals);
      navigate("/login/auth", { replace: true });
      return;
    }

    if (body?.type === "InvalidVerificationCode") {
      const left = body.attempts_left ?? 0;
      throw new Error(
        left > 0
          ? t`That code is wrong. ${left} attempts left.`
          : t`This code has expired or was used up. Request a new one.`,
      );
    }

    throw body ?? new Error(t`Couldn't verify the code, try again.`);
  }

  return (
    <>
      <Show
        when={kind === "verify"}
        fallback={
          <FlowTitle
            subtitle={
              <Trans>
                We've sent you a verification email. Please allow up to 10
                minutes for it to arrive.
              </Trans>
            }
          >
            <Trans>Check your email</Trans>
          </FlowTitle>
        }
      >
        <FlowTitle
          subtitle={
            <Trans>
              We've sent a 6-digit code to {email}. Enter it below to finish
              signing up. It's valid for 15 minutes.
            </Trans>
          }
        >
          <Trans>Enter verification code</Trans>
        </FlowTitle>
        <Form onSubmit={verify}>
          <TextField
            required
            autofocus
            name="code"
            label={t`Verification code`}
            placeholder="000000"
            inputmode="numeric"
            autocomplete="one-time-code"
            maxlength={7}
            minlength={6}
          />
          <Button type="submit" size="md">
            <Trans>Verify and continue</Trans>
          </Button>
        </Form>
      </Show>
      <Row align justify>
        <A href="..">
          <Button variant="text">
            <Symbol size={18}>arrow_back</Symbol> <Trans>Back</Trans>
          </Button>
        </A>
        <Show when={kind === "verify"}>
          <A href="/login/resend">
            <Button variant="text">
              <Trans>Resend code</Trans>
            </Button>
          </A>
        </Show>
        <Show when={email}>
          <MailProvider email={email} />
        </Show>
      </Row>
    </>
  );
}
