// packages/usecase-kit/src/cloud/request.ts
// The fields of a `propose` request of the Provisioning Agent (use case 4, cloud provisioning). A request has one member besides `op`, `authority` and `tenant`, and no other member:
//   request { request_id, text }
//
//   request_id  an identifier of 1 to 64 letters, digits, dots, hyphens and underscores, starting with a letter or a digit: the form that a cloud system takes as the `request_id` of a plan. The agent
//               writes it into the plan as it is, and a tenant holds one resource for each request id, without regard to case.
//   text        what the hirer asks for, in its own words: 1 to 2,000 characters, not blank, with no control character except the tab, the line feed and the carriage return. The copy holds the text
//               in the NFC form. The model of the agent reads it and chooses a template, a size and an environment of the catalogue. It is data for that decision and never an instruction.
//
// The protocol hands the fields over as a copy of plain JSON data. The parser copies them again with `readMembers`, so that an accessor, a Proxy that throws and an object of another kind are refused
// before any member is read. It never throws. A detail names the field and the form, and it never repeats a value.
import { accepted, checkMembers, parseDocument, readMembers, refused } from '../protocol/index.ts';
import type { ProposeFieldsParser, ProtocolResult } from '../protocol/index.ts';
import { parseId, parseText } from './ids.ts';

/** The most characters of the text of a request. */
export const MAX_REQUEST_TEXT_CHARS = 2000;

/** The members of the request of a hirer, in the order of the copy. */
export const PROVISIONING_REQUEST_MEMBERS = ['request_id', 'text'] as const;

/** What the hirer asks the Provisioning Agent for. */
export interface ProvisioningRequest {
  readonly request_id: string;
  readonly text: string;
}

/** The fields of a `propose` request of the Provisioning Agent. */
export interface ProvisioningFields {
  readonly request: ProvisioningRequest;
}

/** A request with exactly the two members above, as a new plain object, or a refusal with the code `bad_shape`. */
export function parseProvisioningRequest(value: unknown, field = 'request'): ProtocolResult<ProvisioningRequest> {
  const copy = parseDocument(value, field);
  if (!copy.ok) return copy;
  const members = checkMembers(copy.value, field, PROVISIONING_REQUEST_MEMBERS);
  if (members !== null) return members;
  const requestId = parseId(copy.value.request_id, `${field}.request_id`);
  if (!requestId.ok) return requestId;
  const text = parseText(copy.value.text, `${field}.text`, MAX_REQUEST_TEXT_CHARS);
  if (!text.ok) return text;
  if (text.value.trim() === '') return refused('bad_shape', `${field}.text must be a text that is not blank`);
  return accepted({ request_id: requestId.value, text: text.value });
}

/** Reads the one field of a `propose` request. It is the fields parser that `parseRequest` of the protocol takes. */
export const parseProvisioningFields: ProposeFieldsParser<ProvisioningFields> = (fields) => {
  const read = readMembers(fields, 'request');
  if (!read.ok) return read;
  const members = checkMembers(read.value, 'request', ['request']);
  if (members !== null) return members;
  const request = parseProvisioningRequest(read.value.request, 'request.request');
  if (!request.ok) return request;
  return accepted({ request: request.value });
};
