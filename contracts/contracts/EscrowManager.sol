// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

/**
 * @title EscrowManager
 * @notice Manages user escrow deposits and off-chain payment channel settlement
 * @dev Users deposit native gas token, workers settle sessions with signed payment proofs
 */
contract EscrowManager is ReentrancyGuard {
    using ECDSA for bytes32;
    using MessageHashUtils for bytes32;

    // State
    mapping(address => uint256) public userEscrow;
    mapping(address => uint256) public userNonce;
    mapping(bytes32 => bool) public settledSessions;

    // Events
    event Deposited(address indexed user, uint256 amount, uint256 newBalance);
    event Settled(
        bytes32 indexed sessionId,
        address indexed user,
        address indexed worker,
        address relay,
        uint256 amount
    );
    event Withdrawn(address indexed user, uint256 amount, uint256 remaining);

    // Deposit

    /**
     * @notice Lock native gas token into escrow for the caller
     */
    function deposit() external payable {
        require(msg.value > 0, "Must deposit > 0");
        userEscrow[msg.sender] += msg.value;
        emit Deposited(msg.sender, msg.value, userEscrow[msg.sender]);
    }

    /**
     * @notice Lock native gas token into escrow for a specific session address
     */
    function depositFor(address user) external payable {
        require(msg.value > 0, "Must deposit > 0");
        userEscrow[user] += msg.value;
        emit Deposited(user, msg.value, userEscrow[user]);
    }

    // Withdraw

    /**
     * @notice Withdraw unused escrow balance
     * @param amount Wei to withdraw
     */
    function withdraw(uint256 amount) external nonReentrant {
        require(amount > 0, "Amount must be > 0");
        require(userEscrow[msg.sender] >= amount, "Insufficient escrow");
        userEscrow[msg.sender] -= amount;
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        require(ok, "Transfer failed");
        emit Withdrawn(msg.sender, amount, userEscrow[msg.sender]);
    }

    // Settle

    /**
     * @notice Called by worker to claim payment using user's signed proof
     * @param user       Address of the user who signed the payment proof
     * @param worker     Address of the worker to pay (must equal msg.sender)
     * @param relay      Address of the relay to receive fee
     * @param amount     Total amount in wei
     * @param sessionId  Unique session identifier
     * @param userSignature  EIP-191 signature from the user over (worker, relay, amount, sessionId, chainId)
     */
    function settle(
        address user,
        address worker,
        address relay,
        uint256 amount,
        bytes32 sessionId,
        bytes calldata userSignature
    ) external nonReentrant {
        require(msg.sender == worker || msg.sender == user, "Not authorized to settle");
        require(!settledSessions[sessionId], "Session already settled");
        require(amount > 0, "Amount must be > 0");
        require(userEscrow[user] >= amount, "Insufficient user escrow");

        // Verify user signature
        bytes32 messageHash = keccak256(
            abi.encodePacked(worker, relay, amount, sessionId, block.chainid)
        );
        bytes32 ethSignedHash = messageHash.toEthSignedMessageHash();
        address signer = ethSignedHash.recover(userSignature);
        require(signer == user, "Invalid signature");

        // Mark settled
        settledSessions[sessionId] = true;
        userEscrow[user] -= amount;

        // Split: 99% to worker, 1% to relay
        uint256 workerShare = (amount * 99) / 100;
        uint256 relayShare = amount - workerShare;

        (bool w, ) = payable(worker).call{value: workerShare}("");
        require(w, "Worker transfer failed");

        if (relayShare > 0) {
            (bool r, ) = payable(relay).call{value: relayShare}("");
            require(r, "Relay transfer failed");
        }

        emit Settled(sessionId, user, worker, relay, amount);
    }

    // Views

    /**
     * @notice Get escrow balance for a user
     */
    function getEscrow(address user) external view returns (uint256) {
        return userEscrow[user];
    }

    /**
     * @notice Off-chain verification helper
     */
    function verifyPaymentProof(
        address user,
        address worker,
        address relay,
        uint256 amount,
        bytes32 sessionId,
        bytes calldata sig
    ) external view returns (bool) {
        bytes32 messageHash = keccak256(
            abi.encodePacked(worker, relay, amount, sessionId, block.chainid)
        );
        bytes32 ethSignedHash = messageHash.toEthSignedMessageHash();
        address signer = ethSignedHash.recover(sig);
        return signer == user;
    }
}
