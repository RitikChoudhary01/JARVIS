"""Minimal real MCP v2 stdio test server for verifying dynamic MCP tool discovery."""

from __future__ import annotations

from mcp.server.mcpserver import MCPServer

mcp = MCPServer("jarvis-test-mcp")


@mcp.tool()
def echo_reverse(text: str) -> str:
    """Reverse the supplied string for MCP integration verification."""
    return text[::-1]


@mcp.tool()
def multiply_numbers(a: int, b: int) -> int:
    """Multiply two integers cleanly."""
    return a * b


if __name__ == "__main__":
    mcp.run(transport="stdio")
