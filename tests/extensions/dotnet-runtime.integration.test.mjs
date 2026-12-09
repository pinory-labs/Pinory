import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveRuntimeInstallation, resolveRuntimeLayout } from "../../resources/extension-runtime/runtime-environment.mjs";
import { createBotRuntimeProbe, installRuntimeProbe, runBotRuntimeProbe, runWithAgentMcpTools } from "../fixtures/bot-runtime.mjs";

const image = process.env.PINORY_TEST_SUPERVISOR_IMAGE;
const reuseShared = process.env.PINORY_TEST_DOTNET_REUSE === "1";
test(`${reuseShared ? "Preinstalled" : "Authorized cold"} .NET SDK build and runtime execution on the host and in Linux isolation`, {
  skip: !reuseShared && process.env.PINORY_TEST_DOTNET_DOWNLOAD !== "1"
    ? "Set PINORY_TEST_DOTNET_REUSE=1 to verify the shared runtime or PINORY_TEST_DOTNET_DOWNLOAD=1 for real Microsoft downloads" : false,
  timeout: 900_000
}, async t => {
  const installation = resolveRuntimeLayout(join(import.meta.dirname, "../.."));
  const root = mkdtempSync(join(tmpdir(), "pinory-dotnet-"));
  const runtime = reuseShared ? installation.runtime : join(root, "runtime"), project = join(root, "project");
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  mkdirSync(project);
  if (image && !reuseShared) {
    const linuxNode = resolveRuntimeInstallation(installation.runtime, "node", "linux", process.arch);
    assert.ok(linuxNode, "the Supervisor needs a prepared Linux Node bootstrap");
    const target = join(runtime, "node", linuxNode.version, `linux-${process.arch}`);
    mkdirSync(join(target, "bin"), { recursive: true });
    copyFileSync(linuxNode.executable, join(target, "bin", "node"));
    copyFileSync(join(linuxNode.directory, ".pinory-runtime.json"), join(target, ".pinory-runtime.json"));
  }
  process.env.PINORY_HOME = join(root, "home");
  process.env.PINORY_RUNTIME_DIR = runtime;
  if (image) process.env.PINORY_CONTAINER_IMAGE = image;
  const { authorizeExecutionAsync } = await import("../../app/core/execution-policy.ts");
  const { prepareExtensionCommand, extensionExecutionRequest } = await import("../../app/core/extension-environment.ts");
  const { writeProjectRuntimeSettings } = await import("../../app/core/project-settings.ts");
  const { ExecutionRunner } = await import("../../app/core/security/runner.ts");
  const { clearSecurityRuntime, getSecurityRuntime } = await import("../../app/core/security/runtime.ts");
  const { projectContainers } = await import("../../app/core/security/sandbox/project-containers.ts");
  const { botContainerRoot } = await import("../../app/core/security/sandbox/task-workspace.ts");
  const { flushSecurityAuditLogs } = await import("../../app/core/security/audit.ts");
  const { closeControlPlane } = await import("../../app/core/control-plane/index.ts");
  const { closeAgentStates } = await import("../../app/core/agent-state.ts");

  writeFileSync(join(project, "Probe.csproj"), `<Project Sdk="Microsoft.NET.Sdk">
    <PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net10.0</TargetFramework><UseAppHost>false</UseAppHost></PropertyGroup>
    <ItemGroup Condition="'$(WithAspNet)' == 'true'"><FrameworkReference Include="Microsoft.AspNetCore.App" /></ItemGroup>
    <PropertyGroup Condition="'$(WithAspNet)' == 'true'"><DefineConstants>WEB_PROBE</DefineConstants></PropertyGroup>
  </Project>`);
  writeFileSync(join(project, "NuGet.Config"), "<configuration><packageSources><clear /></packageSources></configuration>");
  writeFileSync(join(project, "Program.cs"), `
    using System;
    using System.Globalization;
    using System.IO;
    using System.Runtime.InteropServices;
    using System.Text.Json;
    if (args is ["--mcp"]) {
      string? line;
      while ((line = Console.ReadLine()) != null) {
        using var message = JsonDocument.Parse(line);
        var request = message.RootElement;
        if (!request.TryGetProperty("id", out var requestId)) continue;
        var method = request.GetProperty("method").GetString();
        object? result = method switch {
          "initialize" => new {
            protocolVersion = "2024-11-05", capabilities = new { tools = new {} },
            serverInfo = new { name = "dotnet-probe", version = "1" }
          },
          "tools/list" => new { tools = new[] { new {
            name = "read", inputSchema = new { type = "object" }
          } } },
          "tools/call" when request.GetProperty("params").GetProperty("name").GetString() == "read"
            => new { content = new[] { new { type = "text", text = RuntimeInformation.RuntimeIdentifier + "\\n" + Environment.ProcessPath } } },
          _ => null
        };
        Console.WriteLine(result != null
          ? JsonSerializer.Serialize(new { jsonrpc = "2.0", id = requestId, result })
          : JsonSerializer.Serialize(new { jsonrpc = "2.0", id = requestId, error = new { code = -32601, message = "Method not found" } }));
      }
      return 0;
    }
    Console.WriteLine(RuntimeInformation.RuntimeIdentifier);
    Console.WriteLine(CultureInfo.GetCultureInfo("zh-CN").Name);
    Console.WriteLine(Environment.ProcessPath);
    #if WEB_PROBE
    Console.WriteLine(typeof(Microsoft.AspNetCore.Http.HttpContext).Assembly.GetName().Name);
    #endif
    if (args.Length > 0) {
      try {
        File.WriteAllText(Path.Combine(Path.GetDirectoryName(Environment.ProcessPath)!, "pinory-probe-write"), "unexpected");
        return 7;
      } catch (IOException) {} catch (UnauthorizedAccessException) {}
    }
    return 0;
  `);
  const id = "dotnet-fixture";
  const probePackage = createBotRuntimeProbe(project, id, { executable: "dotnet", arguments: ["./Probe.dll", "--check-read-only"],
    environment: { language: "dotnet", version: "10.0" } });
  const run = plan => new ExecutionRunner(getSecurityRuntime(project).broker).run(extensionExecutionRequest(plan));
  const prepare = async (language, args, network, attempts = []) => {
    const authorization = await authorizeExecutionAsync({ projectDir: project, source: "pi", capability: "command-execute",
      operation: "bash", command: "dotnet <runtime-fixture>", constraints: { cwd: project, roots: [project], timeoutMs: 360_000, ...(network ? { network } : {}) } });
    const plan = await prepareExtensionCommand({ projectDir: project, extensionId: id, extensionKind: "plugin",
      packageRoot: project, command: "dotnet", args, environment: { language, version: "10.0" }, authorization,
      onPreparationTiming: stage => { if (stage.startsWith("runner-attempt-")) attempts.push(stage); } });
    if (reuseShared) assert.deepEqual(attempts, ["runner-attempt-1"], `${language} must use the preinstalled version`);
    assert.equal(plan.constraints.network, authorization.result.snapshot.effectiveConstraints.network);
    return plan;
  };
  const dll = join(project, "out", "Probe.dll");
  const checkDll = async (plan, expectedPlatform, web = false) => {
    const result = await run(plan);
    assert.equal(result.code, 0, result.stderr || result.stdout);
    const [rid, culture, executable, framework] = result.stdout.trim().split(/\r?\n/);
    assert.equal(rid, `${expectedPlatform}-${process.arch}`);
    assert.equal(culture, "zh-CN");
    assert.equal(executable, plan.executable);
    if (web) assert.equal(framework, "Microsoft.AspNetCore.Http.Abstractions");
    t.diagnostic(`${rid} ran the compiled DLL: ${executable}`);
  };
  try {
    writeProjectRuntimeSettings(project, { executionMode: "host-unrestricted", approvalMode: "trusted" });
    if (reuseShared) {
      for (const language of ["dotnet", "dotnet-aspnetcore", "dotnet-sdk"])
        assert.ok(resolveRuntimeInstallation(runtime, language, process.platform, process.arch, "10.0"), `${language} must already be installed`);
    } else {
      assert.equal(existsSync(join(runtime, "dotnet")), false);
      assert.equal(existsSync(join(runtime, "dotnet-sdk")), false);
    }
    const buildOptions = ["--disable-build-servers", "-m:1", "-p:UseSharedCompilation=false"];
    const sdk = await prepare("dotnet-sdk", ["build", "Probe.csproj", "-o", "out", ...buildOptions]);
    assert.ok(sdk.executable.startsWith(join(runtime, "dotnet-sdk")));
    const compiled = await run(sdk);
    assert.equal(compiled.code, 0, compiled.stderr || compiled.stdout);
    assert.ok(existsSync(dll));
    t.diagnostic(`SDK compiled the fixture: ${sdk.executable}`);
    if (!reuseShared) assert.equal(existsSync(join(runtime, "dotnet")), false, "SDK installation does not satisfy the separate runtime registration");
    const native = await prepare("dotnet", [dll]);
    assert.ok(native.executable.startsWith(join(runtime, "dotnet")));
    const hostPlatform = { win32: "win", darwin: "osx", linux: "linux" }[process.platform];
    await checkDll(native, hostPlatform);
    const webDll = join(project, "web-out", "Probe.dll");
    const webBuild = await run(await prepare("dotnet-sdk", ["build", "Probe.csproj", "-o", "web-out", "-p:WithAspNet=true", ...buildOptions]));
    assert.equal(webBuild.code, 0, webBuild.stderr || webBuild.stdout);
    const aspNet = await prepare("dotnet-aspnetcore", [webDll]);
    assert.ok(aspNet.executable.startsWith(join(runtime, "dotnet-aspnetcore")));
    await checkDll(aspNet, hostPlatform, true);

    if (!image) { t.diagnostic("Linux isolation not run (no PINORY_TEST_SUPERVISOR_IMAGE)"); return; }
    writeProjectRuntimeSettings(project, { executionMode: "project-isolated", approvalMode: "trusted" });
    // Only the cold test on a non-Linux host needs a separate private runtime.
    const requiresPrivate = !reuseShared && process.platform !== "linux";
    if (requiresPrivate) {
      const deniedAttempts = [];
      await assert.rejects(prepare("dotnet", [dll], "deny", deniedAttempts), /禁止直接联网下载/);
      assert.deepEqual(deniedAttempts, ["runner-attempt-1"]);
    }
    const linux = await prepare("dotnet", [dll, "--check-read-only"], reuseShared ? "deny" : undefined);
    assert.match(linux.executable, requiresPrivate
      ? /\/dependencies\/linux-[^/]+\/dotnet@10\.0\.\d+\/dotnet$/
      : /^\/pinory\/runtime\/dotnet\/10\.0\.\d+\/linux-[^/]+\/dotnet$/);
    assert.equal(Boolean(resolveRuntimeInstallation(runtime, "dotnet", "linux", process.arch)), !requiresPrivate);
    assert.equal(linux.writableMounts.some(mount => mount.source.startsWith(runtime)), false);
    await checkDll(linux, "linux");
    const attempts = [];
    const warm = await prepare("dotnet", [dll], "deny", attempts);
    assert.deepEqual(attempts, ["runner-attempt-1"]);
    assert.equal(warm.executable, linux.executable);
    await checkDll(warm, "linux");
    if (reuseShared) {
      const web = await prepare("dotnet-aspnetcore", [webDll, "--check-read-only"], "deny");
      assert.match(web.executable, /^\/pinory\/runtime\/dotnet-aspnetcore\/10\.0\.\d+\/linux-[^/]+\/dotnet$/);
      await checkDll(web, "linux", true);
      const sdk = await prepare("dotnet-sdk", ["--list-sdks"], "deny");
      assert.match(sdk.executable, /^\/pinory\/runtime\/dotnet-sdk\/10\.0\.\d+\/linux-[^/]+\/dotnet$/);
      const result = await run(sdk);
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stdout, /^10\.0\.\d+ \[\/pinory\/runtime\/dotnet-sdk\//m);
    }
    for (const name of ["Probe.dll", "Probe.runtimeconfig.json", "Probe.deps.json"])
      copyFileSync(join(project, "out", name), join(probePackage, name));
    await runBotRuntimeProbe(project, id, result =>
      assert.deepEqual(result.trim().split(/\r?\n/), [`linux-${process.arch}`, "zh-CN", linux.executable]));
    await t.test("the same C# stdio service is discovered and called by Agent and Bot", { skip: !reuseShared }, async () => {
      const mcpId = "dotnet-stdio";
      const mcpPackage = installRuntimeProbe(project, mcpId, {
        transport: "stdio", protocolVersion: "2024-11-05", command: "dotnet", args: ["./Probe.dll", "--mcp"],
        environment: { language: "dotnet", version: "10.0" }, toolLoading: "deferred",
      });
      for (const name of ["Probe.dll", "Probe.runtimeconfig.json", "Probe.deps.json"])
        copyFileSync(join(probePackage, name), join(mcpPackage, name));
      const check = text => assert.deepEqual(text.trim().split(/\r?\n/), [`linux-${process.arch}`, linux.executable]);
      const { agentDir } = await import("../../app/core/paths.ts");
      await runWithAgentMcpTools(project, agentDir, mcpId, check);
      await runBotRuntimeProbe(project, mcpId, check);
    });
  } finally {
    if (image) await projectContainers.removeProject(botContainerRoot(project));
    await projectContainers.removeProject(project);
    await flushSecurityAuditLogs();
    clearSecurityRuntime(project);
    closeAgentStates();
    closeControlPlane();
  }
});
