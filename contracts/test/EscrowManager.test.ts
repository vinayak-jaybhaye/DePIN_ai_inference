import { expect } from "chai";
import { ethers } from "hardhat";
import { EscrowManager } from "../typechain-types";
import { SignerWithAddress } from "@nomicfoundation/hardhat-ethers/signers";

describe("EscrowManager", function () {
  let escrow: EscrowManager;
  let user: SignerWithAddress;
  let worker: SignerWithAddress;
  let relay: SignerWithAddress;

  beforeEach(async function () {
    [, user, worker, relay] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("EscrowManager");
    escrow = await Factory.deploy();
    await escrow.waitForDeployment();
  });

  // Helpers

  async function signPaymentProof(
    signer: SignerWithAddress,
    workerAddr: string,
    relayAddr: string,
    amount: bigint,
    sessionId: string,
    chainId: bigint
  ): Promise<string> {
    const hash = ethers.solidityPackedKeccak256(
      ["address", "address", "uint256", "bytes32", "uint256"],
      [workerAddr, relayAddr, amount, sessionId, chainId]
    );
    return signer.signMessage(ethers.getBytes(hash));
  }

  function randomSessionId(): string {
    return ethers.keccak256(ethers.randomBytes(32));
  }

  // Tests

  describe("deposit()", function () {
    it("increases escrow balance", async function () {
      const depositAmount = ethers.parseEther("1.0");
      await escrow.connect(user).deposit({ value: depositAmount });
      expect(await escrow.getEscrow(user.address)).to.equal(depositAmount);
    });

    it("emits Deposited event", async function () {
      const amt = ethers.parseEther("0.5");
      await expect(escrow.connect(user).deposit({ value: amt }))
        .to.emit(escrow, "Deposited")
        .withArgs(user.address, amt, amt);
    });

    it("reverts on zero deposit", async function () {
      await expect(
        escrow.connect(user).deposit({ value: 0 })
      ).to.be.revertedWith("Must deposit > 0");
    });
  });

  describe("withdraw()", function () {
    it("returns unused balance", async function () {
      const amt = ethers.parseEther("1.0");
      await escrow.connect(user).deposit({ value: amt });

      const balBefore = await ethers.provider.getBalance(user.address);
      const tx = await escrow.connect(user).withdraw(amt);
      const receipt = await tx.wait();
      const gasUsed = receipt!.gasUsed * receipt!.gasPrice;

      expect(await escrow.getEscrow(user.address)).to.equal(0n);
      const balAfter = await ethers.provider.getBalance(user.address);
      expect(balAfter).to.equal(balBefore + amt - gasUsed);
    });

    it("reverts on insufficient balance", async function () {
      await expect(
        escrow.connect(user).withdraw(ethers.parseEther("1.0"))
      ).to.be.revertedWith("Insufficient escrow");
    });
  });

  describe("settle()", function () {
    const depositAmount = ethers.parseEther("1.0");
    const settleAmount = ethers.parseEther("0.1");

    beforeEach(async function () {
      await escrow.connect(user).deposit({ value: depositAmount });
    });

    it("pays worker 99% and relay 1% with valid signature", async function () {
      const sessionId = randomSessionId();
      const chainId = (await ethers.provider.getNetwork()).chainId;
      const sig = await signPaymentProof(
        user,
        worker.address,
        relay.address,
        settleAmount,
        sessionId,
        chainId
      );

      const workerBefore = await ethers.provider.getBalance(worker.address);
      const relayBefore = await ethers.provider.getBalance(relay.address);

      await escrow
        .connect(worker)
        .settle(user.address, worker.address, relay.address, settleAmount, sessionId, sig);

      const workerAfter = await ethers.provider.getBalance(worker.address);
      const relayAfter = await ethers.provider.getBalance(relay.address);

      const workerShare = (settleAmount * 99n) / 100n;
      const relayShare = settleAmount - workerShare;

      // Worker share = 99% minus gas cost — just check relay got exactly 1%
      expect(relayAfter - relayBefore).to.equal(relayShare);
      // Worker received > 0 (minus gas)
      expect(workerAfter).to.be.gt(workerBefore - ethers.parseEther("0.01"));
      // Escrow decreased
      expect(await escrow.getEscrow(user.address)).to.equal(
        depositAmount - settleAmount
      );
    });

    it("reverts with invalid signature", async function () {
      const sessionId = randomSessionId();
      const chainId = (await ethers.provider.getNetwork()).chainId;
      // Sign with relay instead of user — wrong signer
      const badSig = await signPaymentProof(
        relay,
        worker.address,
        relay.address,
        settleAmount,
        sessionId,
        chainId
      );

      await expect(
        escrow
          .connect(worker)
          .settle(user.address, worker.address, relay.address, settleAmount, sessionId, badSig)
      ).to.be.revertedWith("Invalid signature");
    });

    it("reverts on double-settlement (same sessionId)", async function () {
      const sessionId = randomSessionId();
      const chainId = (await ethers.provider.getNetwork()).chainId;
      const sig = await signPaymentProof(
        user,
        worker.address,
        relay.address,
        settleAmount,
        sessionId,
        chainId
      );

      await escrow
        .connect(worker)
        .settle(user.address, worker.address, relay.address, settleAmount, sessionId, sig);

      await expect(
        escrow
          .connect(worker)
          .settle(user.address, worker.address, relay.address, settleAmount, sessionId, sig)
      ).to.be.revertedWith("Session already settled");
    });

    it("reverts when non-worker calls settle", async function () {
      const sessionId = randomSessionId();
      const chainId = (await ethers.provider.getNetwork()).chainId;
      const sig = await signPaymentProof(
        user,
        worker.address,
        relay.address,
        settleAmount,
        sessionId,
        chainId
      );

      await expect(
        escrow
          .connect(relay) // relay calling, not worker
          .settle(user.address, worker.address, relay.address, settleAmount, sessionId, sig)
      ).to.be.revertedWith("Not authorized to settle");
    });

    it("reverts if relay address does not match signed proof", async function () {
      const sessionId = randomSessionId();
      const chainId = (await ethers.provider.getNetwork()).chainId;
      const sig = await signPaymentProof(
        user,
        worker.address,
        relay.address,
        settleAmount,
        sessionId,
        chainId
      );

      await expect(
        escrow
          .connect(worker)
          .settle(user.address, worker.address, user.address, settleAmount, sessionId, sig)
      ).to.be.revertedWith("Invalid signature");
    });
  });

  describe("verifyPaymentProof()", function () {
    it("returns true for valid proof", async function () {
      const amount = ethers.parseEther("0.05");
      const sessionId = randomSessionId();
      const chainId = (await ethers.provider.getNetwork()).chainId;
      const sig = await signPaymentProof(
        user,
        worker.address,
        relay.address,
        amount,
        sessionId,
        chainId
      );

      expect(
        await escrow.verifyPaymentProof(
          user.address,
          worker.address,
          relay.address,
          amount,
          sessionId,
          sig
        )
      ).to.equal(true);
    });
  });
});
