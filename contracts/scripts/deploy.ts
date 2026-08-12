import { ethers } from 'hardhat';
import * as fs from 'fs';
import * as path from 'path';

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log('Deploying contracts with:', deployer.address);
  console.log(
    'Balance:',
    ethers.formatEther(await ethers.provider.getBalance(deployer.address)),
    'native token'
  );

  // Deploy WorkerRegistry
  console.log('\n[1/2] Deploying WorkerRegistry...');
  const RegistryFactory = await ethers.getContractFactory('WorkerRegistry');
  const registry = await RegistryFactory.deploy();
  await registry.waitForDeployment();
  const registryAddr = await registry.getAddress();
  console.log('  WorkerRegistry deployed at:', registryAddr);

  // Deploy EscrowManager
  console.log('[2/2] Deploying EscrowManager...');
  const EscrowFactory = await ethers.getContractFactory('EscrowManager');
  const escrow = await EscrowFactory.deploy();
  await escrow.waitForDeployment();
  const escrowAddr = await escrow.getAddress();
  console.log('  EscrowManager deployed at:', escrowAddr);

  // Write addresses file
  const addresses = {
    WorkerRegistry: registryAddr,
    EscrowManager: escrowAddr,
    network: (await ethers.provider.getNetwork()).chainId.toString(),
    deployer: deployer.address,
    deployedAt: new Date().toISOString(),
  };

  const outPath = path.resolve(__dirname, '../../deployed-addresses.json');
  fs.writeFileSync(outPath, JSON.stringify(addresses, null, 2));
  console.log('\nAddresses written to:', outPath);
  console.log(JSON.stringify(addresses, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
