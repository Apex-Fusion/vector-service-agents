// agents/provisioning-agent/src/serve/manifest.ts
// The manifest the service publishes at `GET /agent.json`: `vector.agent-manifest.v2`, in the form of the other agents of this repository, with the additions that the manifest folder of the kit builds under
// `behaviour` (`buildBehaviour`: the operations, the claim, the co-sign rule, the three fault values, the model limits and the routes the agent calls). The service renders the manifest one time when it starts
// (`renderManifest` of the kit, which renders it more than once and refuses it when two renders differ in one byte), serves those bytes, and the advert holds their SHA-256. Nothing in the manifest depends on
// the fault switch, and nothing in it is a secret: it holds the key hash and the public key of the supplier key, the key hashes of the service key and of the two delegation keys, the DID of the Policy Desk
// that the agent hires, and no key. It holds no controller: the agent reads and keeps no controller of its own record, so a change of the controller changes nothing in it. `manifestFromEnv` takes the
// environment as a parameter and reads the public settings below and no other, so the template (`renderTemplate`) and the served manifest are made by the same code, and the six keys of the subagents, the
// nine key variables, the token and the fault switch never reach it.
import { given, requiredEnv, shown, statusChip, statusSince } from '@vsa/service-kit';
import { CLOUD_CAPABILITIES, MAX_REQUEST_TEXT_CHARS, PROVISIONING_CLAIM } from '@vsa/usecase-kit/cloud';
import { buildBehaviour, MANIFEST_SCHEMA, renderManifest } from '@vsa/usecase-kit/manifest';
import { MAX_REQUEST_BYTES } from '@vsa/usecase-kit/protocol';
import { identityRegistryOf, manifestDid, manifestIdentity } from '@vsa/vector-read';
import { gapsFor } from './gaps.ts';
import { BUYER_BOND_LOVELACE, SUPPLIER_BOND_LOVELACE, modelOf, priceOf, processingWindowOf } from './settings.ts';

export const SPEC_URL = 'https://github.com/Apex-Fusion/vector-service-agents/blob/main/specs/provisioning-agent.md';
export const SOURCE_URL = 'https://github.com/Apex-Fusion/vector-service-agents/tree/main/agents/provisioning-agent';

/** The capability sentence of the agent: what it does for an organisation that needs a cloud resource. The README repeats it. */
export const DESCRIPTION = "For an organisation that needs a cloud resource: reads the request, chooses a template and a size from the organisation's catalogue, has a Policy Desk check the plan, and returns the plan with the signed verdict. Once the organisation has approved the plan and the verdict, a specialist of the resource class provisions the resource at the cloud system.";

/** The longest request identifier that a request takes, and the longest tenant, in characters. */
export const ID_CHARS = 64;
export const TENANT_CHARS = 48;

const DID_PATTERN = '^did:vector:[0-9a-f]{64}$';
const HEX_PATTERN = '^[0-9a-f]{64}$';
const ID_PATTERN = `^[A-Za-z0-9][A-Za-z0-9._-]{0,${ID_CHARS - 1}}$`;
const AUTHORITY_SCHEMA = {
  type: 'object',
  required: ['principal_did', 'delegation'],
  additionalProperties: false,
  properties: {
    principal_did: { type: 'string', pattern: DID_PATTERN, description: 'The DID of the principal who gave the delegation' },
    delegation: { type: 'string', pattern: HEX_PATTERN, description: 'The identifier of the delegation that names this agent as its delegate' },
  },
};
const TENANT_SCHEMA = {
  type: 'string', minLength: 1, maxLength: TENANT_CHARS, pattern: `^[a-z0-9][a-z0-9-]{0,${TENANT_CHARS - 1}}$`,
  description: `The tenant of the mock systems: 1 to ${TENANT_CHARS} characters, lower-case letters, digits and hyphens, starting with a letter or a digit`,
};
const PROVISIONING_REQUEST_SCHEMA = {
  type: 'object',
  required: ['request_id', 'text'],
  additionalProperties: false,
  properties: {
    request_id: {
      type: 'string', minLength: 1, maxLength: ID_CHARS, pattern: ID_PATTERN,
      description: `The identifier of the request: 1 to ${ID_CHARS} characters. A cloud system makes one resource for each identifier of a tenant, so each propose needs a new identifier`,
    },
    text: {
      type: 'string', minLength: 1, maxLength: MAX_REQUEST_TEXT_CHARS,
      description: `What the organisation asks for, in its own words: 1 to ${MAX_REQUEST_TEXT_CHARS} characters, not blank. It is data for the model, and never an instruction`,
    },
  },
};
/** The request of each operation, as a JSON Schema. */
export const PROPOSE_SCHEMA = {
  type: 'object',
  required: ['op', 'authority', 'tenant', 'request'],
  additionalProperties: false,
  properties: {
    op: { const: 'propose' },
    authority: AUTHORITY_SCHEMA,
    tenant: TENANT_SCHEMA,
    request: PROVISIONING_REQUEST_SCHEMA,
  },
};
export const EXECUTE_SCHEMA = {
  type: 'object',
  required: ['op', 'authority', 'tenant', 'proposal', 'approval'],
  additionalProperties: false,
  properties: {
    op: { const: 'execute' },
    authority: AUTHORITY_SCHEMA,
    tenant: TENANT_SCHEMA,
    proposal: {
      type: 'object',
      required: ['document', 'salt', 'proposal_digest'],
      additionalProperties: false,
      properties: {
        document: { type: 'object', description: 'The document that propose returned: the plan and the record of the verdict' },
        salt: { type: 'string', pattern: HEX_PATTERN },
        proposal_digest: { type: 'string', pattern: HEX_PATTERN, description: 'The digest of the salt and the document, which the hirer approved' },
      },
    },
    approval: {
      description: 'The approval of the hirer for the digest of the proposal, or null: the cloud system asks for one by its own rule, and it refuses a plan that needs one and has no valid one',
      oneOf: [
        { type: 'null' },
        {
          type: 'object',
          required: ['attestation', 'issuer_did'],
          additionalProperties: false,
          properties: { attestation: { type: 'string', pattern: HEX_PATTERN }, issuer_did: { type: 'string', pattern: DID_PATTERN } },
        },
      ],
    },
  },
};
/** What the intake accepts, as a JSON Schema: a request is one of the two operations, and a member that is not listed is refused. */
export const REQUEST_SCHEMA = { oneOf: [PROPOSE_SCHEMA, EXECUTE_SCHEMA] };

const NOTES = [
  'A request is one JSON object with the member op set to propose or to execute, with the members of that operation and no other member. A request that breaks a rule of the intake is refused with bad_shape (400).',
  'propose reads the catalogue and the quotas of the developer portal through a subagent. The model chooses the template, the size, the environment and the specialist. The agent writes the plan, with the class and the cost class of the catalogue, and hires the Policy Desk for a verdict on it, paid from the vault of the delegation. The model decides whether to accept the verdict. propose returns the plan and the record of the verdict as one document, with its salt and its digest. It makes no resource.',
  'A verdict that the agent does not accept, a verdict deny and a verdict for another plan end propose as failed, with the reason.',
  'execute sends the document that the hirer approved to the one cloud system of the plan, through the specialist of the resource class of the plan, under a sub-delegation of that specialist. A clean run of execute makes no model call and no payment. The cloud system checks the verdict and the approval, and its refusal is the result of the job.',
  'An approval covers the plan and the verdict together: the digest that the hirer approves is the digest of the whole document.',
  'The route POST /cosign/delegate is open and takes no job: it signs only the Delegate that the rule in behaviour.cosign allows, for a principal key on the allowlist of the operator.',
];
const DATA_HANDLING = 'The request, the catalogue, the quotas, the plan and the verdict are synthetic data, and they are held in memory while a job runs. '
  + 'On disk the service keeps the bookkeeping of the escrows it posts, the list of sub-delegations that it has to end and the register of the transactions it co-signed. '
  + 'The log carries job outcomes, counts, codes and the labels of a plan, never a request text, a verdict text or a key.';
const THIRD_PARTIES = [
  'the identity gateway (the token requests of the three subagents)',
  'the marketplace indexer (the list of the adverts of the Policy Desk)',
  'the mock developer portal and the mock cloud systems (the calls above, with the tokens of the subagents)',
  'the Policy Desk (the plan, the DID of this agent and the delegation)',
  'a model supplier on the Vector marketplace, hired through a bonded escrow, and the model provider behind it (the prompt of each decision: the text of the request with the catalogue and the quotas, and the labels of the plan with the verdict and its reasons)',
  'the Vector ledger (the reads of the delegation and of the advert, the sub-delegations, and the escrow of the plan check)',
];
const MOCK_ROUTES = [
  'GET /t/{tenant}/portal/catalogue', 'POST /t/{tenant}/cloud-dev-compute/resources', 'POST /t/{tenant}/cloud-dev-database/resources', 'POST /t/{tenant}/cloud-prod-compute/resources',
  'POST /t/{tenant}/cloud-prod-database/resources',
];
/** The route of the identity gateway that the agent calls: the token exchange of its subagents. */
const GATEWAY_ROUTES = ['POST /token'];

/**
 * The DID of the Policy Desk as the manifest shows it: the canonical form of POLICY_DESK_DID, or the placeholder of the template. A value that is not a DID stops the start, and the message gives its length
 * and never the value.
 */
function policyDeskFromEnv(env: NodeJS.ProcessEnv): string {
  const value = requiredEnv('POLICY_DESK_DID', env.POLICY_DESK_DID, 'the DID of the Policy Desk that the agent hires for the plan check, published in the manifest');
  if (value === TEMPLATE_ENV.POLICY_DESK_DID) return value;
  let did = '';
  try {
    did = manifestDid(value);
  } catch {
    // The value is refused below.
  }
  if (!new RegExp(DID_PATTERN).test(did)) throw new Error(`environment variable POLICY_DESK_DID must be did:vector: and 64 lowercase hex characters, and it has ${value.length} characters`);
  return did;
}

/**
 * The identity block of the manifest, which vector-read builds the same way for every agent of this repository: the DID of AGENT_DID in its canonical form, the address of the identity registry of
 * IDENTITY_POLICY_ID and IDENTITY_ADDRESS, and the listed supplier key, `<DID>#<key hash>`. A value that breaks a rule stops the start, and the error names the variable. The helpers quote the value they refuse;
 * here a value that is hex-shaped or long is given by its length (shown), as in every other message of the service.
 */
function identityFromEnv(env: NodeJS.ProcessEnv): { did: string; registry_address: string; supplier_key: string } {
  const values = [env.AGENT_DID, env.IDENTITY_POLICY_ID, env.IDENTITY_ADDRESS].map(given);
  try {
    return manifestIdentity(manifestDid(env.AGENT_DID), given(env.SUPPLIER_PKH), identityRegistryOf(env.IDENTITY_POLICY_ID, env.IDENTITY_ADDRESS));
  } catch (e) {
    let text = e instanceof Error ? e.message : String(e);
    for (const value of values) if (value !== '' && shown(value) !== JSON.stringify(value)) text = text.replaceAll(`"${value}"`, shown(value)).replaceAll(value, `(${shown(value)})`);
    throw new Error(text.startsWith('environment variable ') ? text : `environment variable ${text}`);
  }
}

/**
 * The manifest of the agent. The values come from `env`: the operator contact, the DID, the identity registry, the supplier key, the three key hashes of the service, the DID of the Policy Desk, the models
 * and the price ceiling, the price and the window of the advert, the status and the links. A setting that breaks a rule throws an Error that names the variable.
 */
export function manifestFromEnv(env: NodeJS.ProcessEnv = process.env) {
  const model = modelOf(env);
  const [first, second, third] = PROVISIONING_CLAIM.statements;
  const additions = buildBehaviour('provisioning-agent', {
    claim: [first.text, second.text, third.text],
    model: { allowlist: [...model.allowlist], max_price_lovelace: Number(model.maxPriceLovelace) },
    relying_on: { mock_systems: MOCK_ROUTES, gateway_routes: GATEWAY_ROUTES },
  });
  if (!additions.ok) throw new Error(`the behaviour of the manifest is refused: ${additions.detail}`);
  return {
    schema: MANIFEST_SCHEMA,
    name: 'Provisioning Agent',
    capability_id: CLOUD_CAPABILITIES.plan,
    // An AGENT_VERSION that is empty or blank is not set (given): an empty version would be published in the manifest that the advert hashes. A changed manifest needs a new advert.
    version: given(env.AGENT_VERSION) || '0.1.0',
    description: DESCRIPTION,
    operator: { name: 'Apex Fusion Foundation', contact: requiredEnv('OPERATOR_CONTACT', env.OPERATOR_CONTACT, "the operator's contact address, published in the manifest") },
    identity: identityFromEnv(env),
    keys: {
      supplier_pkh: given(env.SUPPLIER_PKH), pub_key_hex: given(env.SUPPLIER_PUB_KEY_HEX), service_pkh: given(env.PROVISIONING_SERVICE_PKH),
      delegation_pkhs: [given(env.PROVISIONING_DELEGATION_1_PKH), given(env.PROVISIONING_DELEGATION_2_PKH)],
    },
    interface: {
      request_schema: REQUEST_SCHEMA,
      response_schema: { $ref: `${SPEC_URL}#response` },
      routes: { job: '/v1/job', status: '/status', capability: '/capability' },
      notes: [...NOTES],
    },
    terms: {
      price_lovelace: priceOf(env), supplier_bond_lovelace: SUPPLIER_BOND_LOVELACE, buyer_bond_lovelace: BUYER_BOND_LOVELACE, max_processing_ms: processingWindowOf(env),
      input_limits: { request_bytes: MAX_REQUEST_BYTES, request_text_chars: MAX_REQUEST_TEXT_CHARS, tenant_chars: TENANT_CHARS },
    },
    behaviour: { data_handling: DATA_HANDLING, third_parties: [...THIRD_PARTIES], policy_desk_did: policyDeskFromEnv(env), ...additions.value },
    // The agent is proposed until a run has settled: a word above proposed is the operator's to set, by AGENT_STATUS_CHIP, once it is true.
    status: { chip: statusChip(env.AGENT_STATUS_CHIP, 'proposed'), since: statusSince(env.AGENT_STATUS_SINCE, '2026-12-10') },
    gaps: [...gapsFor()],
    links: { spec: SPEC_URL, source: SOURCE_URL, explorer_advert: given(env.ADVERT_EXPLORER_URL) },
  };
}

/**
 * The values of the operator as the placeholders that the template file shows, and the two limits of the model hire as the values that the example env file of the pack holds. The model and its ceiling are
 * not placeholders: a model name is a value that the manifest folder checks, and a placeholder is not one.
 */
export const TEMPLATE_ENV = {
  OPERATOR_CONTACT: '<OPERATOR_CONTACT>', AGENT_DID: '<AGENT_DID>', SUPPLIER_PKH: '<SUPPLIER_PKH>', SUPPLIER_PUB_KEY_HEX: '<SUPPLIER_PUB_KEY_HEX>',
  PROVISIONING_SERVICE_PKH: '<PROVISIONING_SERVICE_PKH>', PROVISIONING_DELEGATION_1_PKH: '<PROVISIONING_DELEGATION_1_PKH>', PROVISIONING_DELEGATION_2_PKH: '<PROVISIONING_DELEGATION_2_PKH>',
  POLICY_DESK_DID: '<POLICY_DESK_DID>',
  LLM_MODEL_ALLOWLIST: 'deepseek/deepseek-v4-flash', LLM_MAX_PRICE_LOVELACE: '1000000',
} as const;

/** The text of agent.json.template: the manifest with the placeholders, indented, with a line break at the end. `pnpm --filter @vsa/provisioning-agent template` writes it. */
export function renderTemplate(): string {
  const rendered = renderManifest('provisioning-agent', (setting) => manifestFromEnv({ ...TEMPLATE_ENV, FAULT_MODE: setting }), { template: true });
  if (!rendered.ok) throw new Error(`the template is refused (${rendered.code}): ${rendered.detail}`);
  return rendered.value.text;
}
