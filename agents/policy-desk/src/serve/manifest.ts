// agents/policy-desk/src/serve/manifest.ts
// The manifest of the Policy Desk (`vector.agent-manifest.v2`), and its template. The service renders the manifest once when it starts and serves those bytes at `GET /agent.json`. The advert holds the
// SHA-256 of the same bytes.
//
// The fault switch never reaches the manifest. The builder takes the settings of the operator and never FAULT_MODE, `renderManifest` of the kit renders it for every setting of the fault switch and refuses
// a manifest whose bytes change, and the kit gives the one gap sentence that names the possible values. The active value is in each result only.
//
// No controller. The Policy Desk reads, stores and checks no controller of its own record. The manifest holds its DID, the address of the identity registry and the supplier key, and no member names a
// controller, so the manifest and the advert that holds its hash stay the same when the controller of the record changes. The manifest names no address of the mock service: the two origins are settings
// of the deployment, and the routes that the agent calls stand in `behaviour.relying_on`.
import { given, hexOf, requiredEnv, shown, statusChip, statusSince } from '@vsa/service-kit';
import type { StatusChip } from '@vsa/service-kit';
import { CLOUD_CAPABILITIES, COST_CLASSES, ENVIRONMENTS, POLICY_DESK_CLAIM, RESOURCE_CLASSES } from '@vsa/usecase-kit/cloud';
import { parseMaxPrice, parseModelAllowlist } from '@vsa/usecase-kit/decision';
import { buildBehaviour, renderManifest } from '@vsa/usecase-kit/manifest';
import { MAX_REQUEST_BYTES, PLANCHECK_SCHEMA } from '@vsa/usecase-kit/protocol';
import type { BehaviourAdditions } from '@vsa/usecase-kit/protocol';
import { identityRegistryOf, manifestIdentity } from '@vsa/vector-read';
import { GAPS } from './gaps.ts';
import { keyClashOf } from './keys.ts';
import { BOND_LOVELACE, PRICE_LOVELACE, agentDidOf, processingWindowOf, supplierKeyOf } from './settings.ts';

export const SPEC_URL = 'https://github.com/Apex-Fusion/vector-service-agents/blob/main/specs/policy-desk.md';
export const SOURCE_URL = 'https://github.com/Apex-Fusion/vector-service-agents/tree/main/agents/policy-desk';

/** The name of the agent: the `name` of its manifest. */
export const AGENT_NAME = 'Policy Desk';

const DESCRIPTION =
  "For an assurer: takes the plan of one cloud resource from a provider's agent, checks who sent it, reads the policy set of the hiring organisation, and asks a model to judge the plan against it. "
  + 'It returns a verdict: allow, needs_approval or deny, with reasons. The signed receipt of the job is the signed verdict.';

const DATA_HANDLING =
  'The plan and the policy set are synthetic data, and they are held in memory while a job runs. '
  + 'The service writes to its state directory the bookkeeping of the escrows that it posts for its model call, and nothing of a plan, a policy set or a verdict. '
  + 'The log carries job outcomes, counts and codes, never a plan, a policy set, a verdict, a certificate or a key.';

const THIRD_PARTIES = [
  'the identity gateway (the resolution of the DID of the sender, and the request for the X.509-SVID)',
  'the ledger, read only (the delegation and the escrow paid from a vault)',
  'the policy store of the mock service (the read of the policy set of the tenant of the plan, with the X.509-SVID)',
  'a model supplier on the Vector marketplace, hired through a bonded escrow, and the model provider behind it (the prompt of the decision: the plan and the policy set)',
];

/** The route of the mock service that the service calls: the policy set of a tenant, on the client-certificate host. */
const MOCK_ROUTES = ['GET /t/{tenant}/policy/set'];

/** The routes of the identity gateway that the service calls: the X.509-SVID of the desk, and the resolution of the DID of the sender. */
const GATEWAY_ROUTES = ['POST /spiffe/nonce', 'POST /spiffe/x509-svid', 'GET /1.0/identifiers/{did}'];

const NOTES = [
  `The request is the message of use case 4 (cloud provisioning): its schema is ${PLANCHECK_SCHEMA}, and it holds the DID of the sender, the delegation and the plan of one cloud resource. `
  + 'A request that breaks a rule of the intake is refused with bad_shape (400), before the Claim.',
  'Before the runtime claims the escrow, the service checks the sender, the delegation and the payment from a vault. '
  + 'A check that fails is a refusal with its code (403), and the escrow stays open. A source that cannot be read is 503 check_unavailable. The service takes no approval.',
  'After the Claim, the service reads the policy set of the tenant of the plan from the policy store with its X.509-SVID. A refusal or a failure of the store ends the job with an error, and never with a verdict.',
  'One model call judges the plan against the policy set. The verdict and the reasons are the choice of the model, and no code overrides them.',
  'The verdict names the hash of the plan and the hash of the policy set, and it holds the decision of the model with the sub-receipt of the model supplier. The signed receipt of the job is the signed verdict.',
];

const DID_PATTERN = '^did:vector:[0-9a-f]{64}$';
const HEX_PATTERN = '^[0-9a-f]{64}$';
const ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$';
const TENANT_PATTERN = '^[a-z0-9][a-z0-9-]{0,47}$';
const ID_RULE = '1 to 64 characters, letters, digits, dots, hyphens and underscores, starting with a letter or a digit';

/** What the intake accepts, as a JSON Schema: the message of the kit and its plan, with no member that is not listed. */
export const REQUEST_SCHEMA = {
  type: 'object',
  required: ['schema', 'sender_did', 'delegation', 'plan'],
  additionalProperties: false,
  properties: {
    schema: { const: PLANCHECK_SCHEMA },
    sender_did: { type: 'string', pattern: DID_PATTERN, description: "The DID of the provider's agent that sends the plan" },
    delegation: { type: 'string', pattern: HEX_PATTERN, description: 'The identifier of the delegation that names the sender as its delegate and paid for the job' },
    plan: {
      type: 'object',
      required: ['tenant', 'request_id', 'template', 'class', 'size', 'environment', 'cost_class'],
      additionalProperties: false,
      properties: {
        tenant: { type: 'string', pattern: TENANT_PATTERN, description: 'The tenant of the mock service that the plan is for: 1 to 48 lower-case letters, digits and hyphens, starting with a letter or a digit' },
        request_id: { type: 'string', pattern: ID_PATTERN, description: `The identifier of the request of the hirer: ${ID_RULE}` },
        template: { type: 'string', pattern: ID_PATTERN, description: `The template of the catalogue: ${ID_RULE}` },
        class: { enum: [...RESOURCE_CLASSES], description: 'The resource class of the template' },
        size: { type: 'string', pattern: ID_PATTERN, description: `The size of the template: ${ID_RULE}` },
        environment: { enum: [...ENVIRONMENTS], description: 'The environment: dev for development, prod for production' },
        cost_class: { enum: [...COST_CLASSES], description: 'The cost class that the catalogue gives to the size of the template' },
      },
    },
  },
} as const;

/** A value that stands for itself in the template: the whole text is a name in angle brackets. */
const PLACEHOLDER = /^<[A-Z][A-Z0-9_]*>$/;
const stands = (value: string | undefined): boolean => PLACEHOLDER.test(given(value));

/**
 * The identity registry of IDENTITY_POLICY_ID and IDENTITY_ADDRESS, which vector-read builds the same way for every agent of this repository: the address of the registry that holds the records. A value
 * that breaks a rule throws, and the message never repeats a value that is hex-shaped or long.
 */
function registryOf(env: NodeJS.ProcessEnv) {
  const values = [env.IDENTITY_POLICY_ID, env.IDENTITY_ADDRESS].map(given);
  try {
    return identityRegistryOf(env.IDENTITY_POLICY_ID, env.IDENTITY_ADDRESS);
  } catch (error) {
    let text = (error as Error).message;
    for (const value of values) if (value !== '' && shown(value) !== JSON.stringify(value)) text = text.replaceAll(`"${value}"`, shown(value)).replaceAll(value, `(${shown(value)})`);
    throw new Error(text.startsWith('environment variable ') ? text : `environment variable ${text}`);
  }
}

/** The manifest of the Policy Desk: the members of the manifest v2 that this agent writes, and under `behaviour` the additions of the kit. */
export interface PolicyDeskManifest {
  readonly schema: 'vector.agent-manifest.v2';
  readonly name: string;
  readonly capability_id: string;
  readonly version: string;
  readonly description: string;
  readonly operator: { readonly name: string; readonly contact: string };
  readonly identity: { readonly did: string; readonly registry_address: string; readonly supplier_key: string };
  /** The key hash and the public key of the supplier key, and the key hash of the service key. */
  readonly keys: { readonly supplier_pkh: string; readonly pub_key_hex: string; readonly service_pkh: string };
  readonly interface: {
    readonly request_schema: typeof REQUEST_SCHEMA;
    readonly response_schema: { readonly $ref: string };
    readonly routes: Readonly<Record<string, string>>;
    readonly notes: readonly string[];
  };
  readonly terms: {
    readonly price_lovelace: number;
    readonly supplier_bond_lovelace: number;
    readonly buyer_bond_lovelace: number;
    readonly max_processing_ms: number;
    readonly input_limits: { readonly request_bytes: number };
  };
  readonly behaviour: { readonly data_handling: string; readonly third_parties: readonly string[] } & BehaviourAdditions<'policy-desk'>;
  readonly status: { readonly chip: StatusChip; readonly since: string };
  readonly gaps: readonly string[];
  readonly links: { readonly spec: string; readonly source: string; readonly explorer_advert: string };
}

/**
 * The manifest from the settings of the operator. It reads the public settings only: the contact, the DID, the identity registry, the supplier key, the key hash of the service key, the window, the model
 * limits, the version, the status and the link to the advert. A value that is a name in angle brackets stands for itself, so the same function makes the template (TEMPLATE_ENV); `renderManifest` refuses
 * a served manifest that has one. Any other value of the DID, of the supplier key and of the key hash of the service key must be of the form that its reader takes, so that a key in the wrong line of the
 * environment is refused here and never published. The key hash of the service is not the key hash of the supplier.
 */
export function manifestFromEnv(env: NodeJS.ProcessEnv): PolicyDeskManifest {
  // The template names the DID by a placeholder. A served manifest names a DID, and `renderManifest` refuses a served manifest with a placeholder.
  const template = stands(env.AGENT_DID);
  const window = processingWindowOf(env);
  const allowlist = parseModelAllowlist(requiredEnv('LLM_MODEL_ALLOWLIST', env.LLM_MODEL_ALLOWLIST, 'the models that the service may hire for its decision'));
  if (!allowlist.ok) throw new Error(`environment variable ${allowlist.detail}`);
  const price = parseMaxPrice(requiredEnv('LLM_MAX_PRICE_LOVELACE', env.LLM_MAX_PRICE_LOVELACE, 'the most that a model hire may be priced at, in lovelace'));
  if (!price.ok) throw new Error(`environment variable ${price.detail}`);
  const did = template ? given(env.AGENT_DID) : agentDidOf(env);
  const supplier = stands(env.SUPPLIER_PKH) && stands(env.SUPPLIER_PUB_KEY_HEX) ? { pkh: given(env.SUPPLIER_PKH), pubKeyHex: given(env.SUPPLIER_PUB_KEY_HEX) } : supplierKeyOf(env);
  const servicePkh = stands(env.POLICY_DESK_SERVICE_PKH)
    ? given(env.POLICY_DESK_SERVICE_PKH)
    : hexOf('POLICY_DESK_SERVICE_PKH', requiredEnv('POLICY_DESK_SERVICE_PKH', env.POLICY_DESK_SERVICE_PKH, 'the key hash of the service key, published in the manifest'), 28);
  if (keyClashOf({ pkh: servicePkh }, supplier)) {
    throw new Error("environment variable POLICY_DESK_SERVICE_PKH names the supplier key: the supplier key is the runtime's, and the service key must be a key of its own");
  }
  const [first, second, third] = POLICY_DESK_CLAIM.statements;
  const additions = buildBehaviour('policy-desk', {
    claim: [first.text, second.text, third.text],
    model: { allowlist: allowlist.value, max_price_lovelace: Number(price.value) },
    relying_on: { mock_systems: [...MOCK_ROUTES], gateway_routes: [...GATEWAY_ROUTES] },
  }, { template });
  if (!additions.ok) throw new Error(`the behaviour of the manifest is refused: ${additions.detail}`);
  return {
    schema: 'vector.agent-manifest.v2',
    name: AGENT_NAME,
    capability_id: CLOUD_CAPABILITIES.check,
    version: given(env.AGENT_VERSION) || '0.1.0',
    description: DESCRIPTION,
    operator: { name: 'Apex Fusion Foundation', contact: requiredEnv('OPERATOR_CONTACT', env.OPERATOR_CONTACT, "the operator's contact address, published in the manifest") },
    identity: manifestIdentity(did, supplier.pkh, registryOf(env)),
    keys: { supplier_pkh: supplier.pkh, pub_key_hex: supplier.pubKeyHex, service_pkh: servicePkh },
    interface: {
      request_schema: REQUEST_SCHEMA,
      response_schema: { $ref: `${SPEC_URL}#response` },
      routes: { job: '/v1/job', status: '/status', capability: '/capability' },
      notes: [...NOTES],
    },
    terms: {
      price_lovelace: PRICE_LOVELACE,
      supplier_bond_lovelace: BOND_LOVELACE,
      buyer_bond_lovelace: BOND_LOVELACE,
      max_processing_ms: window,
      input_limits: { request_bytes: MAX_REQUEST_BYTES },
    },
    behaviour: { data_handling: DATA_HANDLING, third_parties: [...THIRD_PARTIES], ...additions.value },
    // Absent or empty is `proposed` since the day the service was built. The operator sets a word above it, by AGENT_STATUS_CHIP, once it is true.
    status: { chip: statusChip(env.AGENT_STATUS_CHIP, 'proposed'), since: statusSince(env.AGENT_STATUS_SINCE, '2026-12-10') },
    gaps: [...GAPS],
    links: { spec: SPEC_URL, source: SOURCE_URL, explorer_advert: given(env.ADVERT_EXPLORER_URL) },
  };
}

/**
 * The settings that stand as placeholders in the template: the values that the operator gives. The two model settings have the values of the example environment, because the template has no placeholder
 * for a model name.
 */
export const TEMPLATE_ENV = {
  OPERATOR_CONTACT: '<OPERATOR_CONTACT>',
  AGENT_DID: '<AGENT_DID>',
  SUPPLIER_PKH: '<SUPPLIER_PKH>',
  SUPPLIER_PUB_KEY_HEX: '<SUPPLIER_PUB_KEY_HEX>',
  POLICY_DESK_SERVICE_PKH: '<POLICY_DESK_SERVICE_PKH>',
  LLM_MODEL_ALLOWLIST: 'deepseek/deepseek-v4-flash',
  LLM_MAX_PRICE_LOVELACE: '1000000',
} as const;

/** The text of agent.json.template: the manifest with the placeholders, indented, with a line break at the end. `pnpm --filter @vsa/policy-desk template` writes it. It is never served. */
export function renderTemplate(): string {
  const rendered = renderManifest('policy-desk', (setting) => manifestFromEnv({ ...TEMPLATE_ENV, FAULT_MODE: setting }), { template: true });
  if (!rendered.ok) throw new Error(`the template is refused (${rendered.code}): ${rendered.detail}`);
  return rendered.value.text;
}
