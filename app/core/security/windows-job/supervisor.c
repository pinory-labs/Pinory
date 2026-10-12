// SPDX-License-Identifier: MIT
// A per-command WinAPI supervisor. No CLR, shell, service or shared identity.
#ifndef _WIN32_WINNT
#define _WIN32_WINNT 0x0601
#endif
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <wchar.h>
#include <stdint.h>

static wchar_t *decode(const wchar_t *value) {
  size_t length = wcslen(value), used = 0;
  unsigned int bits = 0, count = 0;
  char *utf8 = calloc(length + 1, 1);
  if (!utf8) return NULL;
  for (size_t i = 0; i < length; i++) {
    wchar_t c = value[i]; int n;
    if (c == L'=') break;
    if (c >= L'A' && c <= L'Z') n = c - L'A';
    else if (c >= L'a' && c <= L'z') n = c - L'a' + 26;
    else if (c >= L'0' && c <= L'9') n = c - L'0' + 52;
    else if (c == L'+') n = 62;
    else if (c == L'/') n = 63;
    else { free(utf8); return NULL; }
    bits = (bits << 6) | n; count += 6;
    if (count >= 8) { count -= 8; utf8[used++] = (char)(bits >> count); }
  }
  int size = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8, -1, NULL, 0);
  wchar_t *result = size ? calloc(size, sizeof(wchar_t)) : NULL;
  if (result) MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8, -1, result, size);
  free(utf8); return result;
}

int wmain(int argc, wchar_t **argv) {
  HANDLE job = NULL, parent = NULL;
  PROCESS_INFORMATION target = {0};
  STARTUPINFOEXW startup = {0};
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
  wchar_t *command = NULL, *cwd = NULL;
  BOOL assigned = FALSE, attributesInitialized = FALSE;
  DWORD exitCode = 1, error = 0;
  const char *operation = "arguments";
  SIZE_T attributeSize = 0;
  if (argc != 8) goto cleanup;
  command = decode(argv[2]); cwd = decode(argv[3]);
  if (!command || !cwd) goto cleanup;
#define CHECK(call, label) do { operation = label; if (!(call)) { error = GetLastError(); goto cleanup; } } while (0)
  CHECK((job = CreateJobObjectW(NULL, NULL)) != NULL, "CreateJobObject");
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  DWORD processes = wcstoul(argv[4], NULL, 10);
  uint64_t memory = wcstoull(argv[5], NULL, 10);
  if (processes) { limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS; limits.BasicLimitInformation.ActiveProcessLimit = processes; }
  if (memory) { limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_JOB_MEMORY; limits.JobMemoryLimit = (SIZE_T)memory; }
  CHECK(SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limits, sizeof(limits)), "SetInformationJobObject");
  CHECK((parent = OpenProcess(SYNCHRONIZE, FALSE, wcstoul(argv[6], NULL, 10))) != NULL, "OpenProcess(parent)");
  HANDLE handles[3] = {GetStdHandle(STD_INPUT_HANDLE), GetStdHandle(STD_OUTPUT_HANDLE), GetStdHandle(STD_ERROR_HANDLE)};
  for (int i = 0; i < 3; i++) CHECK(SetHandleInformation(handles[i], HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT), "SetHandleInformation");
  startup.StartupInfo.cb = sizeof(startup);
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = handles[0]; startup.StartupInfo.hStdOutput = handles[1]; startup.StartupInfo.hStdError = handles[2];
  InitializeProcThreadAttributeList(NULL, 1, 0, &attributeSize);
  startup.lpAttributeList = calloc(attributeSize, 1);
  CHECK(startup.lpAttributeList != NULL, "allocate attributes");
  CHECK(InitializeProcThreadAttributeList(startup.lpAttributeList, 1, 0, &attributeSize), "InitializeProcThreadAttributeList");
  attributesInitialized = TRUE;
  CHECK(UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles, sizeof(handles), NULL, NULL), "UpdateProcThreadAttribute");
  CHECK(CreateProcessW(NULL, command, NULL, NULL, TRUE, CREATE_NO_WINDOW | CREATE_SUSPENDED | EXTENDED_STARTUPINFO_PRESENT, NULL, *cwd ? cwd : NULL, &startup.StartupInfo, &target), "CreateProcess(suspended)");
  CHECK(AssignProcessToJobObject(job, target.hProcess), "AssignProcessToJobObject");
  assigned = TRUE;
  // Only the supervisor emits this frame, before user code is resumed.
  char ready[512];
  int n = WideCharToMultiByte(CP_UTF8, 0, argv[7], -1, ready, sizeof(ready) - 32, NULL, NULL);
  CHECK(n > 0, "ready token");
  int bytes = snprintf(ready + n - 1, sizeof(ready) - n + 1, ":%lu\n", (unsigned long)target.dwProcessId) + n - 1;
  DWORD written;
  CHECK(WriteFile(handles[1], ready, bytes, &written, NULL) && written == (DWORD)bytes, "ready frame");
  CHECK(ResumeThread(target.hThread) != (DWORD)-1, "ResumeThread");
  HANDLE waitHandles[2] = {target.hProcess, parent};
  DWORD waited = WaitForMultipleObjects(2, waitHandles, FALSE, INFINITE);
  CHECK(waited != WAIT_FAILED, "WaitForMultipleObjects");
  if (waited == WAIT_OBJECT_0 + 1) exitCode = 137;
  else CHECK(GetExitCodeProcess(target.hProcess, &exitCode), "GetExitCodeProcess");
  operation = NULL;
cleanup:
  if (operation) fprintf(stderr, "Pinory Job: %s failed (%lu)\n", operation, (unsigned long)error);
  // Never leave an unassigned suspended child alive; assigned children die with the Job.
  if (!assigned && target.hProcess) TerminateProcess(target.hProcess, 1);
  if (job) CloseHandle(job);
  if (target.hThread) CloseHandle(target.hThread);
  if (target.hProcess) CloseHandle(target.hProcess);
  if (parent) CloseHandle(parent);
  if (attributesInitialized) DeleteProcThreadAttributeList(startup.lpAttributeList);
  free(startup.lpAttributeList);
  free(command); free(cwd);
  return (int)exitCode;
}
