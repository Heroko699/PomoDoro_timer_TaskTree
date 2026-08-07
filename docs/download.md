# Download and build

## Download the source

From the repository page, choose **Code → Download ZIP**, extract it, and open a
PowerShell window in the extracted folder. Git users can use:

```powershell
git clone <repository-url>
cd pomodoro-widget
```

Install dependencies and launch the app:

```powershell
npm install
npm start
```

## Create a Windows build

The release build is an unpacked, portable Windows folder. Build it with:

```powershell
npm install
npm run pack
```

The executable is:

```text
release/win-unpacked/Pomodoro Widget.exe
```

For a single portable executable instead, run:

```powershell
npm run pack:portable
```

The resulting versioned `.exe` is written to `release/`.

To make a shareable ZIP from that build:

```powershell
Compress-Archive -Path release/win-unpacked -DestinationPath release/Pomodoro-Widget-win-x64.zip -Force
```

The generated `release/` directory is intentionally ignored by Git. For a
public download, attach the ZIP to a tagged repository release so the source
commit and binary stay traceable.

## Verify before sharing

```powershell
npm test
npm run build:renderer
npm run pack
```

The app stores user data separately under
`%APPDATA%\pomodoro-widget\pomodoro.json`; deleting or replacing the build does
not delete the timer history.
