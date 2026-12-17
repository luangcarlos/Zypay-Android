import { getPublicKey, utils,signAsync,Point,recoverPublicKeyAsync } from './vendor/secp256k1/index.js';
import { keccak_256 } from './vendor/hashes/sha3.js';
import { bytesToHex,hexToBytes } from './vendor/hashes/utils.js';

const encoder = new TextEncoder();
const chainId = 42220;
const version = 1;
const purpose = encoder.encode('Zypay2/wallet/v1/');
const grant=(owner,url)=>keccak_256(encoder.encode(JSON.stringify([
  'Zypay2/Asaas/1',new URL('../',import.meta.url).href,owner,url
])));
export async function signGrant(secret,owner,url) {
  return bytesToHex(await signAsync(grant(owner,url),secret,{format:'recovered',prehash:false}));
}
export async function verifyGrant(address,owner,url,signature) {
  if (!/^[a-f0-9]{130}$/.test(signature)) return false;
  const key=await recoverPublicKeyAsync(hexToBytes(signature),grant(owner,url),{prehash:false});
  return address.toLowerCase()==='0x'+bytesToHex(keccak_256(Point.fromBytes(key).toBytes(false).slice(1)).slice(-20));
}
const bytes = (value, length) => value instanceof Uint8Array && value.length === length;

export class WalletError extends Error {
  constructor(message = 'Não foi possível verificar a carteira. Os dados originais foram preservados.') {
    super(message);
  }
}

// O endereço EVM usa os últimos 20 bytes do Keccak-256 de X || Y, com checksum EIP-55.
export function addressOf(secret) {
  const pub = getPublicKey(secret, false);
  const hex = bytesToHex(keccak_256(pub.subarray(1)).slice(-20));
  const check = bytesToHex(keccak_256(encoder.encode(hex)));
  return '0x' + hex.replace(/[a-f]/g, (letter, i) =>
    parseInt(check[i], 16) >= 8 ? letter.toUpperCase() : letter);
}

// Argon2id com domínio e salt próprios. O verificador salvo no login não abre a carteira.
async function encryptionKey(derive, salt) {
  const raw = await derive(new Uint8Array([...purpose, ...salt]));
  try {
    return await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  } finally {
    raw.fill(0);
  }
}

function parameters(id, wallet) {
  const additionalData = encoder.encode(`Zypay2/wallet/${version}/${chainId}/${id}/${wallet.address}`);
  return { name: 'AES-GCM', iv: wallet.iv, additionalData, tagLength: 128 };
}

export async function seal(id, secret, derive) {
  const wallet = {
    version, chainId, address: addressOf(secret),
    salt: crypto.getRandomValues(new Uint8Array(16)),
    iv: crypto.getRandomValues(new Uint8Array(12))
  };
  const key = await encryptionKey(derive, wallet.salt);
  try {
    const sealed = await crypto.subtle.encrypt(parameters(id, wallet), key, secret);
    wallet.ciphertext = new Uint8Array(sealed);
  } catch {
    throw new WalletError('Não foi possível cifrar a chave da carteira. Nenhuma alteração foi salva.');
  }
  return wallet;
}

export async function createWallet(id, derive) {
  const secret = utils.randomSecretKey();
  try {
    return await seal(id, secret, derive);
  } finally {
    secret.fill(0);
  }
}

export async function withSecret({ id, wallet }, derive, operation) {
  if (wallet?.version !== version || wallet.chainId !== chainId ||
      typeof wallet.address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(wallet.address) ||
      !bytes(wallet.iv, 12) || !bytes(wallet.salt, 16) || !bytes(wallet.ciphertext, 48)) {
    throw new WalletError();
  }
  // Chave AES da sessão (não extraível) ou derivação da senha.
  const key = derive instanceof CryptoKey ? derive : await encryptionKey(derive, wallet.salt);
  let secret;
  try {
    try {
      const raw = await crypto.subtle.decrypt(parameters(id, wallet), key, wallet.ciphertext);
      secret = new Uint8Array(raw);
      if (addressOf(secret) !== wallet.address) throw new WalletError();
    } catch {
      throw new WalletError();
    }
    return await operation(secret);
  } finally {
    secret?.fill(0);
  }
}

export const verifyWallet = (entry, derive) => withSecret(entry, derive, () => true);
// Chave da carteira para a sessão aberta: só existe na memória da aba, não pode ser
// exportada e é descartada ao sair ou bloquear. Conferida contra o endereço antes de valer.
export async function sessionKey(entry, derive) {
  const key = await encryptionKey(derive, entry.wallet.salt);
  await withSecret(entry, key, () => true);
  return key;
}
export const reencryptWallet = (entry, derive, next) =>
  withSecret(entry, derive, secret => seal(entry.id, secret, next));
export const revealKey = (entry, derive) =>
  withSecret(entry, derive, secret => '0x' + bytesToHex(secret));
