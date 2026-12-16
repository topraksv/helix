import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { friendlyAuthError } from "../../src/kit/auth/auth-errors";
import { tr } from "../../src/i18n/tr";

describe("friendly auth errors", () => {
  it("maps the distinct Supabase failure families to their own Turkish messages", () => {
    expect(friendlyAuthError("Invalid login credentials")).toBe(tr.auth.errInvalidCredentials);
    expect(friendlyAuthError("User already registered")).toBe(tr.auth.errUserExists);
    expect(friendlyAuthError("Request rate limit reached")).toBe(tr.auth.errRateLimit);
    expect(friendlyAuthError("TypeError: Network request failed")).toBe(tr.auth.errNetwork);
    expect(friendlyAuthError("Failed to fetch")).toBe(tr.auth.errNetwork);
    expect(friendlyAuthError("Password should be at least 6 characters")).toBe(tr.auth.errWeakPassword);
    expect(friendlyAuthError("Email not confirmed")).toBe(tr.auth.errEmailNotConfirmed);
    expect(friendlyAuthError("Email address not authorized")).toBe(tr.auth.errEmailDelivery);
    expect(friendlyAuthError("Error sending recovery email")).toBe(tr.auth.errEmailDelivery);
    expect(friendlyAuthError("Error sending confirmation email")).toBe(tr.auth.errEmailDelivery);
    expect(friendlyAuthError("Error sending email change email")).toBe(tr.auth.errEmailDelivery);
    expect(friendlyAuthError("Unable to validate email address: invalid format")).toBe(tr.auth.errInvalidEmail);
  });

  it("maps expired sessions and server failures instead of a generic fallback", () => {
    expect(friendlyAuthError("Invalid Refresh Token: Refresh Token Not Found")).toBe(tr.auth.errSessionExpired);
    expect(friendlyAuthError("JWT expired")).toBe(tr.auth.errSessionExpired);
    // "password should be" is also inside Auth's same-password refusal; it must not read as weak.
    expect(friendlyAuthError("New password should be different from the old password.")).toBe(tr.auth.errSamePassword);
    expect(friendlyAuthError("same_password")).toBe(tr.auth.errSamePassword);
    expect(friendlyAuthError("Internal Server Error")).toBe(tr.auth.errService);
    expect(friendlyAuthError("Error 503: Service Unavailable")).toBe(tr.auth.errService);
    expect(friendlyAuthError("something unexpected")).toBe(tr.auth.errGeneric);
  });
});

describe("server-side password policy", () => {
  const config = readFileSync(join(process.cwd(), "supabase/config.toml"), "utf8");

  it("requires strong new passwords and current-password verification", () => {
    expect(config).toMatch(/^minimum_password_length = 8$/m);
    expect(config).toMatch(/^secure_password_change = true$/m);
    expect(config).toMatch(/\[auth\.email\][\s\S]*?^enable_confirmations = true$/m);
  });

  // A code, not a link: nothing a mail scanner fetches can spend it, it works
  // on whichever device reads the mail, and a link-free message is what spam
  // filters score lowest.
  it.each([
    ["confirmation", "Helix hesabını onayla"],
    ["recovery", "Helix şifre yenileme kodun"],
    ["email_change", "Helix e-posta adresi değişikliği"],
  ])("mails the %s as a five-minute code with no link, subject or body built to pass spam filters", (kind, subject) => {
    expect(config).toMatch(/^otp_expiry = 300$/m);
    expect(config).toMatch(new RegExp(`\\[auth\\.email\\.template\\.${kind}\\]\\nsubject = "${subject}"\\ncontent_path = "\\./supabase/templates/${kind}\\.html"$`, "m"));
    const template = readFileSync(join(process.cwd(), `supabase/templates/${kind}.html`), "utf8");
    expect(template).toContain("{{ .Token }}");
    expect(template).not.toMatch(/href=|<img|TokenHash|ConfirmationURL|&#(8199|65279|847);|Gital/);
  });

  it("asks both addresses of an e-mail change for a code of their own, and leaves no address to come back to", () => {
    expect(config).toMatch(/^double_confirm_changes = true$/m);
    expect(config).toMatch(/^additional_redirect_urls = \[\]$/m);
    const template = readFileSync(join(process.cwd(), "supabase/templates/email_change.html"), "utf8");
    expect(template).toContain("{{ .Email }}");
    expect(template).toContain("{{ .NewEmail }}");
  });
});
