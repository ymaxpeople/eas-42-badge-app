import { parseAbi } from "viem";

export const easAbi = parseAbi([
  "struct AttestationRequestData { address recipient; uint64 expirationTime; bool revocable; bytes32 refUID; bytes data; uint256 value; }",
  "struct AttestationRequest { bytes32 schema; AttestationRequestData data; }",
  "struct Attestation { bytes32 uid; bytes32 schema; uint64 time; uint64 expirationTime; uint64 revocationTime; bytes32 refUID; address recipient; address attester; bool revocable; bytes data; }",
  "struct RevocationRequestData { bytes32 uid; uint256 value; }",
  "struct RevocationRequest { bytes32 schema; RevocationRequestData data; }",
  "struct MultiAttestationRequest { bytes32 schema; AttestationRequestData[] data; }",
  "function attest(AttestationRequest request) payable returns (bytes32)",
  "function multiAttest(MultiAttestationRequest[] multiRequests) payable returns (bytes32[])",
  "function revoke(RevocationRequest request) payable",
  "function getAttestation(bytes32 uid) view returns (Attestation)",
  "function isAttestationValid(bytes32 uid) view returns (bool)",
  "event Attested(address indexed recipient, address indexed attester, bytes32 uid, bytes32 indexed schemaUID)",
  "event Revoked(address indexed recipient, address indexed attester, bytes32 uid, bytes32 indexed schemaUID)",
]);

export const schemaRegistryAbi = parseAbi([
  "struct SchemaRecord { bytes32 uid; address resolver; bool revocable; string schema; }",
  "function getSchema(bytes32 uid) view returns (SchemaRecord)",
]);

export const proxyAbi = parseAbi([
  "struct Signature { uint8 v; bytes32 r; bytes32 s; }",
  "struct AttestationRequestData { address recipient; uint64 expirationTime; bool revocable; bytes32 refUID; bytes data; uint256 value; }",
  "struct DelegatedProxyAttestationRequest { bytes32 schema; AttestationRequestData data; Signature signature; address attester; uint64 deadline; }",
  "function attestByDelegation(DelegatedProxyAttestationRequest delegatedRequest) payable returns (bytes32)",
  "struct MultiDelegatedProxyAttestationRequest { bytes32 schema; AttestationRequestData[] data; Signature[] signatures; address attester; uint64 deadline; }",
  "function multiAttestByDelegation(MultiDelegatedProxyAttestationRequest[] multiDelegatedRequests) payable returns (bytes32[])",
  "struct RevocationRequestData { bytes32 uid; uint256 value; }",
  "struct DelegatedProxyRevocationRequest { bytes32 schema; RevocationRequestData data; Signature signature; address revoker; uint64 deadline; }",
  "function revokeByDelegation(DelegatedProxyRevocationRequest delegatedRequest) payable",
  "function getRevokeTypeHash() pure returns (bytes32)",
  "function getAttester(bytes32 uid) view returns (address)",
  "function getName() view returns (string)",
  "function version() view returns (string)",
  "function getAttestTypeHash() pure returns (bytes32)",
  "function getDomainSeparator() view returns (bytes32)",
  "function getEAS() view returns (address)",
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
]);
