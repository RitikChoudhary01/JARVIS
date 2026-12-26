# JARVIS Examples

Make sure JARVIS Core (`:8844`) is running:
```powershell
python -m uvicorn jarvis_core.server:app --host 127.0.0.1 --port 8844
```

## 1. Python Quick Task & Multi-Lane Batch
```powershell
python examples/quick_task.py
```

## 2. Live Vision Observation (`POST /vision/see`)
```powershell
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8844/vision/see -ContentType "application/json" -Body '{"question":"What window is active right now?"}'
```

## 3. Voice Service Health (`:3001`)
```powershell
Invoke-RestMethod http://127.0.0.1:3001/health
```
