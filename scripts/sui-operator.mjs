/**
 * Creates the SENTINEL operator keypair (the key that pays auto-approved
 * amounts from agent vaults) and asks the testnet faucet for gas.
 *
 *   node scripts/sui-operator.mjs            # new key + faucet
 *   node scripts/sui-operator.mjs --no-faucet
 *
 * Prints the lines to add to web/.env.local. The secret is printed once and
 * never written to disk by this script.
 */
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { getFaucetHost, requestSuiFromFaucetV3 } from "@mysten/sui/faucet";

const network = process.env.SUI_NETWORK ?? "testnet";
const kp = new Ed25519Keypair();
const address = kp.getPublicKey().toSuiAddress();

console.log(`Operator address: ${address}\n`);
if (!process.argv.includes("--no-faucet") && network !== "mainnet") {
  try {
    await requestSuiFromFaucetV3({ host: getFaucetHost(network), recipient: address });
    console.log(`Requested ${network} SUI from the faucet.\n`);
  } catch (e) {
    console.log(`Faucet request failed (${e.message}). Fund the address at https://faucet.sui.io instead.\n`);
  }
}
console.log("Add to web/.env.local:\n");
console.log(`SUI_NETWORK=${network}`);
console.log(`SUI_OPERATOR_SECRET=${kp.getSecretKey()}`);
console.log("SUI_PACKAGE_ID=<id printed by `sui client publish` in move/sentinel>");
