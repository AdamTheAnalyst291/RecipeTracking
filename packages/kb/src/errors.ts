/** An error whose message is safe to print: the token has already been removed from it. */
export class KbError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KbError";
  }
}

const TOKEN_SHAPE = /\b(?:ntn|secret)_[A-Za-z0-9_-]{8,}/g;

/** Replaces the token, and anything shaped like a Notion token, so nothing printed can carry one. */
export function redact(text: string, token?: string): string {
  let out = text;
  if (token && token.length > 0) out = out.split(token).join("[token hidden]");
  return out.replace(TOKEN_SHAPE, "[token hidden]");
}
