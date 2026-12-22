# Partner guide

Start here. It covers what to set up on your laptop, who does what, and the rules that can get us disqualified. **For the current state and what to do next, read [HANDOFF.md](HANDOFF.md).**

**Submissions close Wed 23 December 2026, 11:59 PM IST. We aim to submit by 5:00 PM.**

The full plan is in [IMPLEMENTATION_PLAN.md](IMPLEMENTATION_PLAN.md). How the program works, file by file, is in [docs/DESIGN.md](docs/DESIGN.md). Where they differ, the design is newer.

## 1. The hackathon in short

[Night Shift](https://www.wemakedevs.org/hackathons/nightshift): build a team of AI agents that does a developer chore overnight, on its own.

- **Tirion** (Sonar's coding agent) must write our code.
- **Omega** (Future AGI's framework) must run our agents.
- **SonarQube Cloud** must pass on our `main` branch.
- The agents must run for **6 hours in a row with nobody touching them**, and keep a log.
- If the program is killed halfway and restarted, it must carry on, not start over.

## 2. Set up your laptop

Do these in order. It should all be finished before you write any code.

### Accounts
- [ ] **Register** on the [hackathon page](https://www.wemakedevs.org/hackathons/nightshift) with your own WeMakeDevs account. Every member must do this.
- [ ] Join the [WeMakeDevs Discord](https://discord.gg/wemakedevs). It has Tirion and Omega help channels.
- [x] GitHub invite to this repo accepted.
- [ ] Only if you will run Tirion yourself: sign it in to an AI subscription you already have. **We don't buy anything for this project.** Reading, testing and filming need no AI account.

### Tools
You need **Git**, **Node.js 22.18 or newer**, the **GitHub CLI** and **Tirion**.

On a Mac with [Homebrew](https://brew.sh):

```bash
brew install git node gh
curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh
```

On Windows, install [Git](https://git-scm.com/downloads), [Node.js](https://nodejs.org) and the [GitHub CLI](https://cli.github.com), then follow the Windows steps on the [Tirion site](https://www.tirioncode.com/docs/).

Open a **new** terminal and check them:

```bash
node --version
gh --version
tirion --version
```

### Sign in

```bash
gh auth login --web --git-protocol https --scopes workflow
tirion auth login --setup      # only if you will run Tirion yourself
```

Type passwords and keys only into the terminal prompt.

### Get the code

```bash
gh repo clone Sai03SkAr/Night-Shift
cd Night-Shift
npm install
npm test
```

Commits in a public repo show your email address. To hide it, turn on "Keep my email addresses private" in [GitHub email settings](https://github.com/settings/emails), copy the `noreply` address shown there, and run this inside the repo:

```bash
git config user.email "PASTE-YOUR-NOREPLY-ADDRESS"
```

### Final check
Run `tirion doctor`. If your model provider shows a warning, fix that first. Then message Sai: "setup done".

## 3. Who does what

Tirion has written most of the program on Sai's Mac already, so your most useful jobs now are the ones that need a second person:

| Sai | You |
|---|---|
| Keeping the Mac plugged in, lid open, for the overnight run | Reading the README and following it on your laptop, as a stranger would |
| Starting the overnight run | Reading the Morning Report and saying what is unclear |
| Reviewing the results in the morning | The demo video (3 minutes or less) |

Agree on any swap before starting it, so we don't both do the same thing.

**The planted bugs are secret until the run ends.** A script hid a few small bugs in the sample shop, [corner-shop](https://github.com/Sai03SkAr/corner-shop), to test whether Alibi finds them. If you spot one, tell nobody, don't fix it and don't open an issue.

**Today's checkpoints (Tue 22 December, IST)**

| Time | Must be true |
|---|---|
| 18:00 | The kill-and-restart test passes on the finished engine |
| 19:30 | Practice run on 3 real pull requests, usage measured |
| 20:30 | No new features, only fixes |
| **21:30** | **The overnight run starts** |

## 4. Rules we must follow

Breaking one of these can disqualify us. The official list is [here](https://www.wemakedevs.org/hackathons/nightshift/rules).

1. **Tirion writes the project code.** Other AI tools are allowed for help, but Tirion must be the main one. Tell Sai every AI tool you use, because the README must list them all.
2. **Nothing faked.** No edited logs, staged demo clips or recycled old projects. If something fails, we say so.
3. **No secrets in the repo, ever.** That means keys, tokens, `.env` files and webhook links. Deleting one later doesn't help, because Git keeps the history. If one slips in, cancel that key straight away and tell Sai.
4. **Don't change or weaken the SonarQube gate**, and don't hide code from it to make it pass. Fix the code.
5. **No code, data or accounts from a job.**
6. **All project code is written during the hackathon.**
7. **Security tests run only against our own sample app**, on our own laptops. Never against a live site or anyone else's code.

## 5. How we work together

- Work on a branch, never directly on `main`: `git switch -c your-name/short-topic`
- Keep pull requests small, and merge only when tests and SonarQube are green.
- Run `git pull` before you start anything new.
- Never force-push to `main`.
- Install Omega only from **`@future-agi`** (for example `@future-agi/omega-core`). **Never install from `@omega`.** Omega's own examples import that name, so change it when you copy code.
- **Record your screen while Tirion builds.** The video must show it, and we can't film it honestly afterwards.
- Stuck for more than 20 minutes? Tell the other person, then ask on Discord.

## 6. During the overnight run (21:30 to 06:00)

**Don't touch anything.** Answering a question from the agents counts as touching them, and the 6 hours would start again.

- Don't push, merge, comment or change settings in either project repo.
- Don't use the Claude account the run is using, not even for chat. It shares one usage limit.
- Don't log in to the laptop that is running it.

In the morning, read the log before changing anything.

## 7. Before we submit

- [ ] Both of us registered
- [ ] SonarQube gate green on `main`
- [ ] Log shows 6 or more untouched hours
- [ ] README explains what it does, how to run it, and every AI tool used
- [ ] Demo video is 3 minutes or less and opens in a private window
- [ ] Feedback form sent
- [ ] Optional: posts on **both** X and LinkedIn tagging Sonar, Future AGI and WeMakeDevs
- [ ] Optional: star [Omega](https://github.com/future-agi/omega) for the prize draw (one each)
