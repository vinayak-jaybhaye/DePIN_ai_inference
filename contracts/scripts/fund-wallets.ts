import { ethers } from 'hardhat';

async function main() {
  const signers = await ethers.getSigners();
  const funder = signers[0];

  // Fund first 5 accounts with 10 native token each (these are test wallets)
  const targets = signers.slice(1, 6);

  console.log('Funding test wallets from:', funder.address);
  console.log(
    'Funder balance:',
    ethers.formatEther(await ethers.provider.getBalance(funder.address)),
    'native token\n'
  );

  for (const target of targets) {
    const amount = ethers.parseEther('10');
    const tx = await funder.sendTransaction({
      to: target.address,
      value: amount,
    });
    await tx.wait();
    console.log(`  Funded ${target.address} with 10 native token`);
  }

  console.log('\nDone! All test wallets funded.');
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
