// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

/**
 * @title WorkerRegistry
 * @notice On-chain registry for GPU inference workers
 * @dev Workers stake native gas token to register; clients verify stakes on-chain
 */
contract WorkerRegistry {
    // Types
    struct WorkerInfo {
        uint256 stake;
        string modelName;
        uint256 pricePerToken; // in wei
        string relayEndpoint;
        bool active;
        uint256 registeredAt;
    }

    // State
    mapping(address => WorkerInfo) public workers;
    address[] public workerList;
    uint256 public constant MIN_STAKE = 0.001 ether;

    // Events
    event WorkerRegistered(
        address indexed worker,
        string model,
        uint256 pricePerToken,
        uint256 stake
    );
    event WorkerUpdated(address indexed worker, uint256 newPrice, string newRelay);
    event WorkerDeregistered(address indexed worker, uint256 stakeReturned);

    // Register

    /**
     * @notice Register as an inference worker with a stake
     * @param model         Model name the worker serves (e.g. "tinyllama")
     * @param pricePerToken Price per token in wei
     * @param relayEndpoint WebSocket relay URL the worker is reachable on
     */
    function registerWorker(
        string calldata model,
        uint256 pricePerToken,
        string calldata relayEndpoint
    ) external payable {
        require(msg.value >= MIN_STAKE, "Stake below minimum");
        require(!workers[msg.sender].active, "Already registered");
        require(bytes(model).length > 0, "Model name required");
        require(pricePerToken > 0, "Price must be > 0");

        workers[msg.sender] = WorkerInfo({
            stake: msg.value,
            modelName: model,
            pricePerToken: pricePerToken,
            relayEndpoint: relayEndpoint,
            active: true,
            registeredAt: block.timestamp
        });
        workerList.push(msg.sender);

        emit WorkerRegistered(msg.sender, model, pricePerToken, msg.value);
    }

    // Update

    /**
     * @notice Update pricing and relay endpoint
     */
    function updateWorker(
        uint256 newPrice,
        string calldata newRelay
    ) external {
        require(workers[msg.sender].active, "Not registered");
        require(newPrice > 0, "Price must be > 0");

        workers[msg.sender].pricePerToken = newPrice;
        workers[msg.sender].relayEndpoint = newRelay;

        emit WorkerUpdated(msg.sender, newPrice, newRelay);
    }

    // Deregister

    /**
     * @notice Withdraw stake and deactivate
     */
    function deregisterWorker() external {
        WorkerInfo storage w = workers[msg.sender];
        require(w.active, "Not registered");

        uint256 stakeAmount = w.stake;
        w.active = false;
        w.stake = 0;

        // Remove from workerList
        for (uint256 i = 0; i < workerList.length; i++) {
            if (workerList[i] == msg.sender) {
                workerList[i] = workerList[workerList.length - 1];
                workerList.pop();
                break;
            }
        }

        (bool ok, ) = payable(msg.sender).call{value: stakeAmount}("");
        require(ok, "Stake refund failed");

        emit WorkerDeregistered(msg.sender, stakeAmount);
    }

    // Views

    /**
     * @notice Get all active workers
     * @return addrs  Array of worker addresses
     * @return infos  Array of WorkerInfo structs
     */
    function getWorkers()
        external
        view
        returns (address[] memory addrs, WorkerInfo[] memory infos)
    {
        // Count active
        uint256 count = 0;
        for (uint256 i = 0; i < workerList.length; i++) {
            if (workers[workerList[i]].active) count++;
        }

        addrs = new address[](count);
        infos = new WorkerInfo[](count);
        uint256 idx = 0;
        for (uint256 i = 0; i < workerList.length; i++) {
            if (workers[workerList[i]].active) {
                addrs[idx] = workerList[i];
                infos[idx] = workers[workerList[i]];
                idx++;
            }
        }
    }

    /**
     * @notice Get info for a single worker
     */
    function getWorker(
        address worker
    ) external view returns (WorkerInfo memory) {
        return workers[worker];
    }

    /**
     * @notice Check if a worker has active stake
     */
    function isStaked(address worker) external view returns (bool) {
        return workers[worker].active && workers[worker].stake >= MIN_STAKE;
    }
}