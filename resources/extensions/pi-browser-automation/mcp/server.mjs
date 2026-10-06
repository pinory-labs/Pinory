// Compatibility path only. Pinory maps the old qualified tool names to its core service.
// A second standalone worker would contend for the same Profile.
throw new Error('Browser MCP is now owned by Pinory. Use the built-in browser tools or pinory.browser.call().');
