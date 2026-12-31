/**
 * Pinned Ed25519 SPKI public key for verifying signed desktop update manifests (T61, ADR-28).
 *
 * SECURITY BOUNDARY:
 * - Only the public verification key is embedded in the application.
 * - The corresponding Ed25519 private signing key is NEVER stored in this repository.
 * - Updates are signed offline by the Owner using scripts/sign-update-manifest.mjs.
 */
export const PINNED_UPDATE_PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA+LTb3J4/XQlwwAmFAj4KevmMM6n2YkQIP7r3HZN8dPk=
-----END PUBLIC KEY-----
`;
