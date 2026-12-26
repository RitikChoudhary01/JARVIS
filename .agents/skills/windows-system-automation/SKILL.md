---
name: windows-system-automation
description: Automation guidelines and control scripts for Windows operating system, PowerShell, CMD execution, process management, keyboard/mouse control, file operations, and clipboard handling.
---

# Windows System Automation Skill

This skill provides standardized procedures, safe command execution practices, and automation rules for managing Windows system environments.

---

## 1. PowerShell & CMD Execution Guidelines

### Execution Standards
- **Shell Preference**: Prefer PowerShell (`powershell -ExecutionPolicy Bypass -Command ...`) over legacy CMD for complex system scripts.
- **Path Handling**: Always enclose Windows file paths in double quotes to handle spaces correctly (`"C:\Program Files\..."`). Use forward slashes or escaped backslashes in code (`C:/Users/...` or `C:\\Users\\...`).
- **Encoding**: Ensure output streams use UTF-8 encoding (`[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`).
- **Error Handling**: Use `$ErrorActionPreference = "Stop"` in PowerShell scripts to fail fast and catch errors explicitly.

### Safe Command Patterns
```powershell
# Check process status safely
Get-Process -Name "python" -ErrorAction SilentlyContinue

# Find active network ports
Get-NetTCPConnection -LocalPort 8000 -ErrorAction SilentlyContinue

# Safe file search with pattern matching
Get-ChildItem -Path "D:\DREAM PROJECT" -Filter "*.py" -Recurse -File
```

---

## 2. Process & Application Control

### Management Rules
- Query running processes prior to starting new instances to prevent port conflicts or duplicate background jobs.
- Use explicit process termination signals (`Stop-Process -Id <PID> -Force` or `taskkill /PID <PID> /F`) only when graceful shutdown fails.
- Monitor CPU and Memory consumption when launching background tasks.

---

## 3. Desktop Automation (Keyboard, Mouse, Clipboard)

### GUI Automation Standards (PyAutoGUI / Windows UI Automation)
- **Safety Failsafe**: Always enable PyAutoGUI failsafe (`pyautogui.FAILSAFE = True`) and set minimum movement pauses (`pyautogui.PAUSE = 0.5`).
- **Relative Coordinates vs UI Automation**:
  - Prefer Windows Accessibility / UI Automation API (`pywinauto`, `uiautomation`) over static coordinate clicks when interacting with desktop applications.
  - When using coordinate-based clicks, verify resolution scaling and multi-monitor setup beforehand.

### Clipboard Handling
- Use Python `pyperclip` or PowerShell `Get-Clipboard` / `Set-Clipboard` for atomic text read/write operations.
- Clear sensitive data (tokens, passwords) from the clipboard immediately after use.

---

## 4. File System & Disk Operations

- Use atomic file writes (write to temporary file, then replace) to prevent corruption.
- Verify directory permissions prior to read/write operations.
- Avoid operating outside project workspace boundaries without explicit user authorization.
