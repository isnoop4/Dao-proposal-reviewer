// Deploy DAOProposalReviewer (Milestone v1) to GenLayer studionet (chain 61999).
// Usage:
//   PRIVATE_KEY=0x<testnet key> node deploy/deploy.mjs
// The key is read from the environment only. This script never prints it
// and never writes it anywhere. Use a testnet-only key.
// Optional env:
//   DAO_NAME                 default "GenBuilders DAO"
//   RULES_FILE               path to a text file with the rules (default: the built-in text below)
//   VOTING_PERIOD_SECONDS    default 259200 (3 days); minimum 60
//   QUORUM_BPS               default 5000 (50 % of members must vote)
//   RPC_URL                  default https://studio.genlayer.com/api
// Output: deployment.json in the repo root (addresses, tx hash and the
// constructor arguments only).
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const RPC_URL = process.env.RPC_URL || "https://studio.genlayer.com/api";
const PRIVATE_KEY = (process.env.PRIVATE_KEY || "").trim();
if (!/^0x[0-9a-fA-F]{64}$/.test(PRIVATE_KEY)) {
  console.error("PRIVATE_KEY env must be 0x + 64 hex (a testnet-only key).");
  process.exit(2);
}

const DEFAULT_RULES =
  "Every proposal must state a clear purpose, a budget in USD, a timeline, and a named person responsible. " +
  "Budgets above 50,000 USD require approval from two independent auditors. " +
  "A proposer may not be a fund recipient without declaring a conflict of interest. " +
  "Proposals must not promise fixed returns or make unverifiable claims. " +
  "Deliverables must be measurable, with clear milestones.";

const DAO_NAME = (process.env.DAO_NAME || "GenBuilders DAO").trim();
const RULES = process.env.RULES_FILE
  ? (await readFile(path.resolve(process.env.RULES_FILE), "utf-8")).trim()
  : DEFAULT_RULES;
const VOTING_PERIOD_SECONDS = Number(process.env.VOTING_PERIOD_SECONDS || 259200);
const QUORUM_BPS = Number(process.env.QUORUM_BPS || 5000);
if (!DAO_NAME) { console.error("DAO_NAME must not be empty"); process.exit(2); }
if (!RULES || RULES.length > 4000) { console.error("rules must be 1-4000 characters"); process.exit(2); }
if (!Number.isInteger(VOTING_PERIOD_SECONDS) || VOTING_PERIOD_SECONDS < 60 || VOTING_PERIOD_SECONDS > 31536000) {
  console.error("VOTING_PERIOD_SECONDS must be an integer from 60 to 31536000"); process.exit(2);
}
if (!Number.isInteger(QUORUM_BPS) || QUORUM_BPS < 1 || QUORUM_BPS > 10000) {
  console.error("QUORUM_BPS must be an integer from 1 to 10000"); process.exit(2);
}

const { createAccount, createClient } = await import("genlayer-js");
const { studionet } = await import("genlayer-js/chains");
const { TransactionStatus } = await import("genlayer-js/types");

const account = createAccount(PRIVATE_KEY);
console.log("Deployer:", account.address);
const client = createClient({ chain: studionet, endpoint: RPC_URL, account });

async function wait(hash, label) {
  console.log(`  waiting for ${label}: ${hash}`);
  try {
    await client.waitForTransactionReceipt({
      hash, status: TransactionStatus.FINALIZED, retries: 120, interval: 5000,
    });
    console.log(`  ${label} FINALIZED`);
    return true;
  } catch (e) {
    console.log(`  ${label} wait timed out (tx may still finalize): ${e.message}`);
    return false;
  }
}

const code = await readFile(path.join(ROOT, "contracts", "dao_proposal_reviewer.py"), "utf-8");
const args = [DAO_NAME, RULES, VOTING_PERIOD_SECONDS, QUORUM_BPS];
console.log("Deploying dao_proposal_reviewer.py …");
console.log(`  dao_name=${JSON.stringify(DAO_NAME)} voting_period_seconds=${VOTING_PERIOD_SECONDS} quorum_bps=${QUORUM_BPS}`);
// Studionet charges protocol fees (Consensus v0.6): every deploy must carry a
// fee distribution and its fee value. Unused budget is refunded at finalization.
const est = await client.estimateTransactionFees();
const fees = { distribution: est.distribution, feeValue: est.feeValue };
console.log(`  fee deposit: ${est.feeValue} wei`);
const deployTx = await client.deployContract({ code, args, fees });
console.log("deploy tx:", deployTx);
const finalized = await wait(deployTx, "deploy");

// genlayer-js returns the deploy tx hash. On fee-charging studionet the outer
// EVM receipt's `to` is the consensus contract, so the contract address is
// read from the GenLayer transaction itself (its recipient).
const deployed = await client.getTransaction({ hash: deployTx });
const contract = deployed?.to_address || deployed?.recipient;
if (!/^0x[0-9a-fA-F]{40}$/.test(contract || "")) {
  throw new Error("could not resolve the contract address from the deploy transaction");
}
if (deployed.txExecutionResultName && deployed.txExecutionResultName !== "FINISHED_WITH_RETURN") {
  console.log("  WARNING: deploy execution result is", deployed.txExecutionResultName);
}
console.log("Contract:", contract);

// A finalized deploy can still have failed inside the constructor, so prove
// the contract answers before writing anything down.
let summary = null;
try {
  summary = JSON.parse(await client.readContract({ address: contract, functionName: "get_summary", args: [] }));
  console.log(`  get_summary: ${summary.dao_name}, owner ${summary.owner}, rules v${summary.rules_version}`);
} catch (e) {
  console.log("  WARNING: get_summary failed, the deployment may not be usable:", e.message);
}

const out = {
  network: "studionet",
  chainId: 61999,
  rpc: RPC_URL,
  version: "milestone-v1",
  deployer: account.address,
  deployTx,
  deployFinalized: finalized,
  contractAddress: contract,
  explorer: `https://explorer-studio.genlayer.com/address/${contract}`,
  constructorArgs: {
    dao_name: DAO_NAME, rules: RULES,
    voting_period_seconds: VOTING_PERIOD_SECONDS, quorum_bps: QUORUM_BPS,
  },
  verified: summary !== null,
  owner: summary ? summary.owner : null,
};
await writeFile(path.join(ROOT, "deployment.json"), JSON.stringify(out, null, 2) + "\n");
console.log("Wrote deployment.json");
console.log("Next: set CONTRACT in docs/index.html to", contract);
