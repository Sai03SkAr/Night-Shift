# Recordings

**[alibi-demo.mp4](alibi-demo.mp4) is the demo video** (2 minutes 24 seconds). Its terminal scenes are cut from the recordings below, the pull request 36 scene replays the night's real log, and the voice is a computer's.

## The recordings behind it

Real terminal recordings from 22 December 2026, converted to video.

| File | What it shows | Speed |
|---|---|---|
| `kill-and-restart-real-tirion.mp4` | `npm run plug-test -- --real`: the shift is killed 10 seconds into a real fix, resumes at the fixer and finishes. Tirion is real. GitHub and SonarQube are stand-ins | 4x |
| `kill-and-restart-stand-ins.mp4` | `npm run plug-test`: the same test with all three tools replaced by stand-ins | real time |
| `tirion-builds-the-engine.mp4` | The output of five Tirion work sessions building the night engine and fixing what review and SonarQube found. One lost its connection twice, and that is left in | 20x |
| `tirion-session.mp4` | One Tirion session in its own terminal view | 4x |

The bar at the top of each video shows its speed and the real time elapsed. Nothing was cut from these four. Two changes were made: the user name in file paths is masked as `*****`, and the bar was added. The engine recording started a few minutes after Tirion did, so its first lines appear at once.
