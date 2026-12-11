// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Script, console2 } from "forge-std/Script.sol";

import { SchemaRegistry } from "contracts/SchemaRegistry.sol";
import { EAS } from "contracts/EAS.sol";
import { EIP712Proxy } from "contracts/eip712/proxy/EIP712Proxy.sol";
import { ISchemaRegistry } from "contracts/ISchemaRegistry.sol";
import { ISchemaResolver } from "contracts/resolver/ISchemaResolver.sol";
import { IEAS } from "contracts/IEAS.sol";

/// Deploys SchemaRegistry -> EAS(registry) -> EIP712Proxy(eas, name) and registers the badge schema.
/// Private key is read from env DEPLOYER_PK (never logged). Output addresses go to ../deploy-out/addresses.json
contract Deploy is Script {
    string public constant SCHEMA = "string eventName,string category,string description";

    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PK");
        string memory proxyName = vm.envOr("PROXY_NAME", string("EIP712Proxy"));
        string memory outFile = vm.envOr("OUT_FILE", string("../deploy-out/addresses.json"));

        vm.startBroadcast(pk);
        SchemaRegistry registry = new SchemaRegistry();
        EAS eas = new EAS(ISchemaRegistry(address(registry)));
        EIP712Proxy proxy = new EIP712Proxy(IEAS(address(eas)), proxyName);
        bytes32 uid = registry.register(SCHEMA, ISchemaResolver(address(0)), true);
        vm.stopBroadcast();

        // deterministic: uid = keccak256(abi.encodePacked(schema, resolver, revocable))
        require(uid == keccak256(abi.encodePacked(SCHEMA, address(0), true)), "uid mismatch");

        console2.log("chainId", block.chainid);
        console2.log("SchemaRegistry", address(registry));
        console2.log("EAS", address(eas));
        console2.log("EIP712Proxy", address(proxy));
        console2.logBytes32(uid);

        string memory k = "addr";
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeAddress(k, "deployer", vm.addr(pk));
        vm.serializeAddress(k, "SchemaRegistry", address(registry));
        vm.serializeAddress(k, "EAS", address(eas));
        vm.serializeAddress(k, "EIP712Proxy", address(proxy));
        string memory json = vm.serializeBytes32(k, "schemaUID", uid);
        vm.writeJson(json, outFile);
    }
}
