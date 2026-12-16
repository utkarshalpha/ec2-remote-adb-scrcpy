# Convrse Device Control

**Convrse Device Control (CDC)** is the operations console for the Android
media boxes and tablets Convrse runs at client sites, reached through tunnels
on the CDM gateway (cdm.convrse.ai): remote ADB, low-latency mirroring, remote
control, app recovery, rooted display protection and diagnostics.

It comes in two forms that share the same device operations:

| Folder | Product | Where it runs |
| --- | --- | --- |
| [`desktop/`](desktop/README.md) | Desktop app, PySide6/Qt (v2.8.0) | Operators' Windows PCs and Apple Silicon Macs |
| [`web/`](web/README.md) | Web console: FastAPI server + React client | The CDM gateway, at `https://cdm.convrse.ai/console/`, from any browser |

The web console imports the desktop app's operations from `desktop/` rather
than copying them, so a fix to a device operation reaches both.

```
desktop/   app sources, tests, Windows and Mac builds, docs
web/       server (*.py), client/ (browser app), static/ (sign-in page),
           tests/, deploy/ (package, install, systemd, nginx)
```

## Checks

CI (`.github/workflows/tests.yml`) runs the desktop tests on Windows and macOS,
the web server tests on Ubuntu with only the web requirements installed, and
the client's type check, tests and build.

```sh
cd desktop && python -m unittest discover -s tests       # desktop
cd web && python -m unittest discover -s tests           # web server
cd web/client && npm test                                # web client
```

See [SECURITY.md](SECURITY.md) for what must never be committed.
