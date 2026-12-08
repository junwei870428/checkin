import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { b64urlDecode, b64urlEncode, randomBytes } from '../../src/worker/crypto';

const enc = new TextEncoder();
const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
};

const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', Uint8Array.from(b)));

const u32 = (n: number) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);

function derInteger(b: Uint8Array) {
  let i = 0;
  while (i < b.length - 1 && b[i] === 0) i++;
  const v = b.slice(i);
  const body = v[0] & 0x80 ? concat(new Uint8Array([0]), v) : v;
  return concat(new Uint8Array([0x02, body.length]), body);
}

function derSignature(raw: Uint8Array) {
  const seq = concat(derInteger(raw.slice(0, 32)), derInteger(raw.slice(32)));
  return concat(new Uint8Array([0x30, seq.length]), seq);
}

export type SoftAuthenticator = Awaited<ReturnType<typeof makeAuthenticator>>;

export async function makeAuthenticator(o: { credentialId?: string; userHandle?: string; uv?: boolean } = {}) {
  const origin = 'http://localhost';
  const { privateKey, publicKey } = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const jwk = (await crypto.subtle.exportKey('jwk', publicKey)) as JsonWebKey;
  const cose = isoCBOR.encode(new Map<number, number | Uint8Array>([[1, 2], [3, -7], [-1, 1], [-2, b64urlDecode(jwk.x!)!], [-3, b64urlDecode(jwk.y!)!]]));
  const id = o.credentialId ?? b64urlEncode(randomBytes(16));
  const rawId = b64urlDecode(id)!;
  const flagsFor = (uv: boolean) => (uv ? UP | UV : UP);
  let userHandle = o.userHandle;
  let signCount = 0;
  const clientData = (type: string, challenge: string) => enc.encode(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const rpIdHash = (rpId: string | undefined) => sha256(enc.encode(rpId ?? 'localhost'));

  return {
    id,
    async register(options: PublicKeyCredentialCreationOptionsJSON): Promise<RegistrationResponseJSON> {
      userHandle = options.user.id;
      const authData = concat(
        await rpIdHash(options.rp.id),
        new Uint8Array([flagsFor(o.uv ?? true) | AT]),
        u32(signCount),
        new Uint8Array(16),
        new Uint8Array([0, rawId.length]),
        rawId,
        cose,
      );
      const attestationObject = isoCBOR.encode(new Map<string, string | Uint8Array | Map<string, never>>([
        ['fmt', 'none'],
        ['attStmt', new Map<string, never>()],
        ['authData', authData],
      ]));
      return {
        id,
        rawId: id,
        type: 'public-key',
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64urlEncode(clientData('webauthn.create', options.challenge)),
          attestationObject: b64urlEncode(attestationObject),
          transports: ['internal', 'hybrid'],
        },
      };
    },
    async login(options: PublicKeyCredentialRequestOptionsJSON, uv = o.uv ?? true): Promise<AuthenticationResponseJSON> {
      signCount += 1;
      const authData = concat(await rpIdHash(options.rpId), new Uint8Array([flagsFor(uv)]), u32(signCount));
      const cd = clientData('webauthn.get', options.challenge);
      const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, concat(authData, await sha256(cd))));
      return {
        id,
        rawId: id,
        type: 'public-key',
        clientExtensionResults: {},
        response: {
          clientDataJSON: b64urlEncode(cd),
          authenticatorData: b64urlEncode(authData),
          signature: b64urlEncode(derSignature(sig)),
          userHandle,
        },
      };
    },
  };
}
