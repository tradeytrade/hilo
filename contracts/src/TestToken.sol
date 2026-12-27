// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice A test-only ERC-20 for Hilo's integration tests, deployed to local anvil chains only.
/// @dev kind 0: an ordinary token.
///      kind 1: takes a 10 % fee (burned) on every transfer that does not involve the owner.
///      kind 2: a honeypot: nobody but the owner may send tokens to `trap` (its pool), so buying
///      works and selling reverts.
contract TestToken {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    address public immutable owner;
    uint8 public immutable kind;
    address public trap;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(string memory name_, string memory symbol_, uint8 kind_, uint256 supply) {
        require(kind_ <= 2, "kind");
        name = name_;
        symbol = symbol_;
        kind = kind_;
        owner = msg.sender;
        totalSupply = supply;
        balanceOf[msg.sender] = supply;
        emit Transfer(address(0), msg.sender, supply);
    }

    function setTrap(address trap_) external {
        require(msg.sender == owner, "owner only");
        trap = trap_;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transfer(address to, uint256 value) external returns (bool) {
        _move(msg.sender, to, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= value, "allowance");
            allowance[from][msg.sender] = allowed - value;
        }
        _move(from, to, value);
        return true;
    }

    function _move(address from, address to, uint256 value) private {
        require(balanceOf[from] >= value, "balance");
        if (kind == 2 && to == trap && from != owner) {
            revert("selling is blocked");
        }
        balanceOf[from] -= value;
        uint256 received = value;
        if (kind == 1 && from != owner && to != owner) {
            uint256 fee = value / 10;
            received = value - fee;
            totalSupply -= fee;
            emit Transfer(from, address(0), fee);
        }
        balanceOf[to] += received;
        emit Transfer(from, to, received);
    }
}
