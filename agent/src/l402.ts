// Parsing of L402 challenges from `WWW-Authenticate`.
//
// Aperture v0.6.4 answers a 402 with two headers, one per scheme:
//   WWW-Authenticate: LSAT macaroon="…", invoice="…"
//   WWW-Authenticate: L402 macaroon="…", invoice="…"
// fetch joins repeated headers with ", ", so the parser reads a list of
// challenges out of one string: a bare token starts a new challenge, a
// `key=value` pair belongs to the one before it.

export type L402Scheme = "L402" | "LSAT";

export type L402Challenge = {
  scheme: L402Scheme;
  macaroon: string;
  invoice: string;
};

type RawChallenge = { scheme: string; params: Record<string, string> };

function parseChallenges(header: string): RawChallenge[] {
  const out: RawChallenge[] = [];
  let i = 0;
  const n = header.length;
  const skip = (chars: string) => {
    while (i < n && chars.includes(header[i]!)) i++;
  };
  const readToken = () => {
    const start = i;
    while (i < n && !" \t,=".includes(header[i]!)) i++;
    return header.slice(start, i);
  };

  while (i < n) {
    skip(" \t,");
    if (i >= n) break;
    const token = readToken();
    skip(" \t");
    if (header[i] === "=" && out.length > 0) {
      i++; // past "="
      skip(" \t");
      let value: string;
      if (header[i] === '"') {
        i++;
        let v = "";
        while (i < n && header[i] !== '"') {
          if (header[i] === "\\" && i + 1 < n) i++;
          v += header[i];
          i++;
        }
        i++; // closing quote
        value = v;
      } else {
        const start = i;
        while (i < n && !" \t,".includes(header[i]!)) i++;
        value = header.slice(start, i);
      }
      out[out.length - 1]!.params[token.toLowerCase()] = value;
    } else if (token) {
      out.push({ scheme: token, params: {} });
    } else {
      i++; // a stray "=" with no challenge before it
    }
  }
  return out;
}

/**
 * Returns the L402 challenge carried by the given `WWW-Authenticate` value(s),
 * or null when none is usable. Prefers the `L402` scheme over the legacy
 * `LSAT` one when a server sends both.
 */
export function parseL402(header: string | null | undefined): L402Challenge | null {
  if (!header) return null;
  const usable = parseChallenges(header)
    .map((c) => ({ ...c, scheme: c.scheme.toUpperCase() }))
    .filter(
      (c): c is RawChallenge & { scheme: L402Scheme } =>
        (c.scheme === "L402" || c.scheme === "LSAT") &&
        !!c.params.macaroon &&
        !!c.params.invoice,
    );
  const pick = usable.find((c) => c.scheme === "L402") ?? usable[0];
  if (!pick) return null;
  return {
    scheme: pick.scheme,
    macaroon: pick.params.macaroon!,
    invoice: pick.params.invoice!,
  };
}

/** The `Authorization` value proving payment: `<scheme> <macaroon>:<preimage>`. */
export function authorization(scheme: L402Scheme, macaroon: string, preimage: string): string {
  return `${scheme} ${macaroon}:${preimage}`;
}
