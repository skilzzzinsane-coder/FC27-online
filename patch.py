#!/usr/bin/env python3
"""
Turns the uploaded single-player FC26 (play.html) into an online 1v1 build.

Strategy
--------
The original engine hard-codes ONE human team (`this.userTeam = 0`) and ONE
controlled player (`this.controlledId`). Everything else is AI. To support a
second human we generalise those two concepts into per-team arrays:

    humanTeams[t]      -> is team t driven by a person?
    controlledIds[t]   -> which player that person is steering
    _chgS/_chgP/... [t] -> per-team charge meters (shoot/pass/lob/through)
    _pvS/_pvP/...   [t] -> per-team "button was held last frame" latches

`update(dt, inputs)` now accepts an ARRAY of two input objects (index = team).
Passing a bare object still works, so single-player behaviour is unchanged.

Two genuine bugs in the original are fixed along the way (see FIX notes).
"""
import re
import sys
import pathlib

SRC = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "/home/user/uploads/play.html")
DST = pathlib.Path(sys.argv[2] if len(sys.argv) > 2 else "/home/user/fc26-online/public/play.html")

src = SRC.read_text(encoding="utf-8", errors="replace")
orig_len = len(src)
applied = []


def sub1(find, replace, label):
    """Replace exactly one occurrence, loudly failing otherwise."""
    global src
    n = src.count(find)
    if n != 1:
        raise SystemExit(f"[patch] {label}: expected 1 occurrence, found {n}\n  ---> {find[:160]}")
    src = src.replace(find, replace, 1)
    applied.append(label)


def find_def(name, prefixes=("}",)):
    """Locate a definition `<prefix>name(args){...}` and return (start, end, text)."""
    i = src.find(name + "(")
    while i != -1:
        if any(src[:i].endswith(p) for p in prefixes):
            k = src.index("(", i)
            depth = 0
            for p in range(k, len(src)):
                if src[p] == "(":
                    depth += 1
                elif src[p] == ")":
                    depth -= 1
                    if depth == 0:
                        break
            if src[p + 1] == "{":
                depth = 0
                for q in range(p + 1, len(src)):
                    if src[q] == "{":
                        depth += 1
                    elif src[q] == "}":
                        depth -= 1
                        if depth == 0:
                            return i, q + 1, src[i:q + 1]
        i = src.find(name + "(", i + 1)
    raise SystemExit(f"[patch] could not locate definition of {name}")


def replace_def(name, new_text, label):
    global src
    a, b, _ = find_def(name)
    src = src[:a] + new_text + src[b:]
    applied.append(label)


# ---------------------------------------------------------------- constructor
sub1(
    'this.controlledId=-1,this.userTeam=0,this._switchLock=-1,',
    'this.controlledId=-1,this.userTeam=0,this._switchLock=-1,'
    'this.humanTeams=[!0,!1],this.controlledIds=[-1,-1],this._switchLocks=[-1,-1],'
    'this._chgS=[0,0],this._chgP=[0,0],this._chgL=[0,0],this._chgT=[0,0],'
    'this._pvS=[!1,!1],this._pvP=[!1,!1],this._pvL=[!1,!1],this._pvT=[!1,!1],'
    'this.charges=[{active:!1,value:0,kind:"pass"},{active:!1,value:0,kind:"pass"}],',
    "constructor: per-team state",
)

# ------------------------------------------------------- new helper methods
sub1(
    "clockString(){",
    "isHuman(t){return !!this.humanTeams[t]}"
    "setHumanTeams(a){this.humanTeams=[!!a[0],!!a[1]]}"
    "_syncLocal(){this.controlledId=this.controlledIds[this.userTeam];"
    "this.charge=this.charges[this.userTeam]}"
    "clockString(){",
    "helpers: isHuman/setHumanTeams/_syncLocal",
)

# ------------------------------------------------------------------- update()
# FIX #1: the original dispatch forgot to forward the input object to the
# set-piece handlers (`this._updateCornerKick(t)` etc). Those handlers wait for
# `e.passHeld` to restart play, so ANY corner / throw-in / goal kick awarded to
# the human team froze the match forever. Verified headlessly before patching.
replace_def(
    "update",
    'update(t,e){var I=Array.isArray(e)?e:[e||null,null];this._in=I;'
    'for(const n of this.players)n.kickCd>0&&(n.kickCd-=t),n.animKick>0&&(n.animKick-=t);'
    'switch(this.phase){'
    'case"kickoff":this._updateKickoff(t,I);break;'
    'case"play":this._updatePlay(t,I);break;'
    'case"goal":this._updateFreeze(t,()=>this._afterGoal());break;'
    'case"halftime":this._updateFreeze(t,()=>this._startSecondHalf());break;'
    'case"cornerkick":this._updateCornerKick(t,I);break;'
    'case"throwin":this._updateThrowIn(t,I);break;'
    'case"goalkick":this._updateGoalKick(t,I);break;'
    'case"freekick":this._updateFreekick(t,I);break;'
    'case"penalty":this._updatePenalty(t,I);break;'
    'case"delay":this._updateDelay(t);break}'
    'this._syncLocal()}',
    "update(): array inputs + forward to set pieces",
)

# ------------------------------------------------------------- player select
replace_def(
    "_selectControlled",
    "_selectControlled(f){for(var i=0;i<2;i++)if(this.isHuman(i))this._selectControlledT(i,f)}"
    "_selectControlledT(tm,f){const e=this.carrier;"
    "if(e&&e.team===tm){this.controlledIds[tm]=e.id;this._switchLocks[tm]=-1;return}"
    "if(this.ball.ownerId<0&&this.ball.targetId>=0){const tr=this.players.find(p=>p.id===this.ball.targetId);"
    "if(tr&&tr.team===tm){this.controlledIds[tm]=tr.id;this._switchLocks[tm]=-1;return}}"
    "if(this._switchLocks[tm]>=0&&!f){this.controlledIds[tm]=this._switchLocks[tm];return}"
    "const n=this.nearestPlayer(this.ball.x,this.ball.z,s=>s.team===tm&&!s.isGK);"
    "n&&(this.controlledIds[tm]=n.id)}",
    "_selectControlled -> per team",
)

# FIX #2: original picked the player nearest the ball *including the one you
# already control*, so Tab frequently switched to yourself. Exclude current.
replace_def(
    "_cycleControlled",
    "_cycleControlled(tm){const t=this.nearestPlayer(this.ball.x,this.ball.z,"
    "s=>s.team===tm&&!s.isGK&&s.id!==this.controlledIds[tm]);"
    "if(t){this.controlledIds[tm]=t.id;this._switchLocks[tm]=t.id}}",
    "_cycleControlled -> per team + real switch",
)

# ---------------------------------------------------------------- _updatePlay
_, _, play = find_def("_updatePlay")
new_play = play.replace(
    "this._resolveTackles(t),e&&this._userActions(t,e),",
    "this._resolveTackles(t);for(var _tm=0;_tm<2;_tm++)if(this.isHuman(_tm)&&e[_tm])this._userActions(t,e[_tm],_tm);",
)
assert new_play != play, "_updatePlay user-actions hook not found"
replace_def("_updatePlay", new_play, "_updatePlay -> both humans act")

# -------------------------------------------------------------------- _think
_, _, think = find_def("_think")
new_think = think.replace(
    'if(s.id===this.controlledId&&s.team===this.userTeam&&this.phase==="play"){this._userMovement(s,t,e);continue}',
    'if(this.isHuman(s.team)&&s.id===this.controlledIds[s.team]&&e[s.team]&&this.phase==="play"){'
    'this._userMovement(s,t,e[s.team]);continue}',
)
assert new_think != think, "_think human branch not found"
# FIX #3: `e` (the input object) was passed where a delta-time was expected,
# poisoning the steering maths for the player running onto a pass.
new_think = new_think.replace(
    "this._steerTo(s,{x:this.ball.x+this.ball.vx*.2,z:this.ball.z+this.ball.vz*.2},e,.98)",
    "this._steerTo(s,{x:this.ball.x+this.ball.vx*.2,z:this.ball.z+this.ball.vz*.2},t,.98)",
)
replace_def("_think", new_think, "_think -> per-team human movement + dt fix")

# -------------------------------------------------------------- _userActions
_, _, ua = find_def("_userActions")
new_ua = ua
new_ua = new_ua.replace("_userActions(t,e){", "_userActions(t,e,tm){", 1)
new_ua = new_ua.replace(
    "const n=this.carrier,s=this.players.find(a=>a.id===this.controlledId),"
    "r=n&&n.team===this.userTeam&&n.id===this.controlledId;if(this.charge.active=!1,r){",
    "const n=this.carrier,s=this.players.find(a=>a.id===this.controlledIds[tm]),"
    "r=n&&n.team===tm&&n.id===this.controlledIds[tm];if(this.charges[tm].active=!1,r){",
    1,
)
for a, b in [
    ("this._chargeShoot", "this._chgS[tm]"),
    ("this._chargePass", "this._chgP[tm]"),
    ("this._chargeLob", "this._chgL[tm]"),
    ("this._chargeThrough", "this._chgT[tm]"),
    ("this._prevShoot", "this._pvS[tm]"),
    ("this._prevPass", "this._pvP[tm]"),
    ("this._prevLob", "this._pvL[tm]"),
    ("this._prevThrough", "this._pvT[tm]"),
    ("this.charge={active:!0,value:", "this.charges[tm]={active:!0,value:"),
    ("n.team!==this.userTeam", "n.team!==tm"),
    ("this._cycleControlled()", "this._cycleControlled(tm)"),
]:
    new_ua = new_ua.replace(a, b)
assert "this.userTeam" not in new_ua and "this.controlledId&" not in new_ua
replace_def("_userActions", new_ua, "_userActions -> per team")

# ------------------------------------------------------------- misc userTeam
sub1(
    "if(t.team===this.userTeam){this.controlledId=t.id;this._switchLock=-1;this._gkHold=99;return}",
    "if(this.isHuman(t.team)){this.controlledIds[t.team]=t.id;this._switchLocks[t.team]=-1;this._gkHold=99;return}",
    "_gkRelease",
)
sub1(
    "userDef=n.id===this.controlledId&&n.team===this.userTeam",
    "userDef=this.isHuman(n.team)&&n.id===this.controlledIds[n.team]",
    "_resolveTackles",
)
sub1(
    "var isU=t.team===this.userTeam&&t.id===this.controlledId;",
    "var isU=this.isHuman(t.team)&&t.id===this.controlledIds[t.team];",
    "_chooseReceiver",
)
sub1(
    "acc=t.team===this.userTeam?.985:Ds.passAccuracy",
    "acc=this.isHuman(t.team)?.985:Ds.passAccuracy",
    "_passTo accuracy",
)
sub1(
    "this.throwTaker=thrower;this.controlledId=thrower.id",
    "this.throwTaker=thrower;this.controlledIds[thrower.team]=thrower.id",
    "_throwIn taker",
)
sub1(
    "this.gkTaker=gk;this.controlledId=gk.id",
    "this.gkTaker=gk;this.controlledIds[gk.team]=gk.id",
    "_goalLineOut gk taker",
)
sub1(
    "this.ckTaker=ckPlayer;this.controlledId=ckPlayer.id",
    "this.ckTaker=ckPlayer;this.controlledIds[ckPlayer.team]=ckPlayer.id",
    "corner taker",
)

# --------------------------------------------------- restart-phase gating
# Every set piece + kickoff: whichever team is human waits for that human's
# button; AI waits on the timer. An 8s failsafe keeps an AFK player from
# freezing an online match.
gate_new = (
    'var _tm={T};var ui=this.isHuman(_tm)?(e&&e[_tm]):null;var start=!1;this.phaseTimer-=t;'
    'if(ui){{if(ui.passHeld||ui.through||ui.lobHeld||ui.shootHeld)start=!0;if(this.phaseTimer<=-8)start=!0}}'
    'else if(this.phaseTimer<=0)start=!0;'
)
for team_expr, label in [
    ("this.kickoffTeam", "kickoff"),
    ("this.fkTeam", "freekick"),
    ("this.pkTeam", "penalty"),
    ("this.ckTeam", "corner"),
    ("this.throwTeam", "throwin"),
    ("this.gkTeam", "goalkick"),
]:
    old = (
        f"var isU={team_expr}===this.userTeam;var start=!1;"
        "if(isU){if(e&&(e.passHeld||e.through||e.lobHeld||e.shootHeld))start=!0}"
        "else{this.phaseTimer-=t;if(this.phaseTimer<=0)start=!0}"
    )
    sub1(old, gate_new.format(T=team_expr), f"restart gate: {label}")

# ------------------------------------------------------------------ HUD tweak
# Right-hand player card should track the OPPONENT of whoever is watching.
sub1(
    "const n=i.carrier;let s=n&&n.team===1?n:i.nearestPlayer(i.ball.x,i.ball.z,a=>a.team===1&&!a.isGK);",
    "const n=i.carrier,oT=1-i.userTeam;"
    "let s=n&&n.team===oT?n:i.nearestPlayer(i.ball.x,i.ball.z,a=>a.team===oT&&!a.isGK);",
    "HUD opponent card",
)

# ------------------------------------------------------- match creation hook
sub1(
    're=new n_(Zr.home,Zr.away,1337+(performance.now()|0)%9999)',
    're=new n_(NETCFG.home,NETCFG.away,NETCFG.seed)',
    "match seed/teams from net config",
)
sub1(
    're.competition=Zr.competition,',
    're.competition=NETCFG.competition,re.userTeam=NETCFG.team,'
    're.setHumanTeams(NETCFG.humans),re._syncLocal(),',
    "match userTeam/humanTeams from net config",
)
sub1(
    'c_(re,()=>location.reload())',
    'c_(re,()=>NET.rematch())',
    "rematch via netcode",
)

# ------------------------------------------------- wait for the net handshake
sub1(
    "async function __(){try{",
    "async function __(){await NET.ready();try{",
    "await handshake before building match",
)

# Original auto-starts the match as soon as assets load. Online we must wait
# for both players, so route the auto-start through the netcode.
sub1(
    'Ga=performance.now(),Pc(),requestAnimationFrame(Lc)',
    'Ga=performance.now(),NET.autoStart(Pc),requestAnimationFrame(Lc)',
    "auto-start gated online",
)

# Host must relay match events (goal/whistle/tackle...) to the guest. Capture
# them at the drain point, which runs once per simulated frame on the host.
sub1(
    "function x_(){for(const i of re.drainEvents())",
    "function x_(){var _evts=re.drainEvents();NET.captureEvents(_evts);for(const i of _evts)",
    "relay match events to guest",
)

# --------------------------------------------------------------- kick off gate
# In online play the local KICK OFF button reports readiness; the match only
# starts when the server says both sides are ready.
sub1(
    'wc.addEventListener("click",Pc);window.addEventListener("keydown",i=>{i.code==="Enter"&&!Qn&&Pc()});__();',
    'window.__fc26Start=Pc;'
    'wc.addEventListener("click",()=>NET.requestStart(Pc));'
    'window.addEventListener("keydown",i=>{i.code==="Enter"&&!Qn&&NET.requestStart(Pc)});__();',
    "kick-off readiness handshake",
)

# ----------------------------------------------------------------- game loop
_, _, loop = find_def("Lc", prefixes=("function ",))
# The frame body is split out of the rAF scheduler so the netcode can also
# drive it from an unthrottled Web Worker clock. Browsers throttle rAF to a
# crawl in background tabs, which on the HOST would freeze the match for BOTH
# players the moment they alt-tabbed.
new_loop = (
    "Lc(i){__fcTick(i,!1);requestAnimationFrame(Lc)}"
    "function __fcTick(i,skipRender){"
    "const t=Math.min((i-Ga)/1e3,.1);Ga=i;"
    "if(Qn&&!wi){"
    "Ki+=t;if(Ki>.25)Ki=.25;let n=0,s=!1;"
    "for(;Ki>=Kr&&n<8;){"
    "const r=Js.cameraGround(),a=r_(r);"
    "if(a.viewToggle)s=!0;"
    "if(NET.isGuest){NET.sendInput(a)}else{re.update(Kr,NET.hostInputs(a));x_()}"
    "Ki-=Kr;n++}"
    "if(s)Js.cycleCamera();"
    "if(NET.isHost)NET.publish(re);"
    "if(NET.isGuest){NET.applySnapshot(re,t);x_()}"
    "}"
    "if(skipRender)return;"
    "const e=Qn&&!wi?t:0;"
    "Js.update(e),Ha&&Ha.update(e),h_(re,t),Cc.render()}"
    "window.__fc26Tick=__fcTick;"
)
assert loop.startswith("Lc(i){")
a, b, _ = find_def("Lc", prefixes=("function ",))
src = src[:a] + new_loop + src[b:]
applied.append("game loop -> net aware + worker-drivable")

# --------------------------------------------------------- inject netcode tag
# ------------------------------------------------------ stadium debug log
# Pre-existing bug in the upload: the success log reads scaleX/scaleY/scaleZ,
# which are out of scope there. It throws on the last line of the GLTF onLoad
# callback, so GLTFLoader swallows it and prints a misleading "failed to parse
# embedded model" error even though the stadium loaded fine.
sub1(
    "      scaleX: scaleX.toFixed(3), scaleY: scaleY.toFixed(3), scaleZ: scaleZ.toFixed(3),\n"
    "      rotationDeg: ROTATION_Y_DEG,\n",
    "      rotationDeg: ROTATION_Y_DEG,\n",
    "fix stadium success-log scope bug",
)

# -------------------------------------------------- strip Cloudflare beacons
# The uploaded page was saved from a Cloudflare-fronted host and still carries
# two injected challenge-platform loaders. They 404 against our own server and
# spam the console, so remove them.
cf = re.findall(r"<script>\(function\(\)\{function c\(\).*?</script>", src, flags=re.S)
if cf:
    for tag in cf:
        src = src.replace(tag, "")
    applied.append(f"removed {len(cf)} Cloudflare beacon script(s)")

# ------------------------------------------------------- on-screen prompts
# Original HUD listed keys that don't match the actual default bindings.
old_prompts = re.search(r'<div class="cluster cluster-prompts" id="prompts">.*?</div>\s*</div>', src, flags=re.S)
if old_prompts:
    new_prompts = (
        '<div class="cluster cluster-prompts" id="prompts">\n'
        '        <div class="prompt"><span class="key">M</span> Pass</div>\n'
        '        <div class="prompt"><span class="key">K</span> Shoot</div>\n'
        '        <div class="prompt"><span class="key">I</span> Through</div>\n'
        '        <div class="prompt"><span class="key">J</span> Lob / Slide</div>\n'
        '        <div class="prompt"><span class="key">Q</span> Sprint</div>\n'
        '        <div class="prompt"><span class="key">Tab</span> Switch</div>\n'
        '        <div class="prompt"><span class="key">V</span> Camera</div>\n'
        '      </div>'
    )
    src = src[:old_prompts.start()] + new_prompts + src[old_prompts.end():]
    applied.append("corrected on-screen key prompts")

netcode = pathlib.Path("/home/user/fc26-online/netclient.js").read_text(encoding="utf-8")
sub1(
    '    <title>FC26</title>',
    '    <title>FC26 Online</title>\n'
    '    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />\n'
    '    <script src="relay.js"></script>\n'
    '    <script>\n' + netcode + '\n    </script>',
    "inject netcode client",
)

DST.parent.mkdir(parents=True, exist_ok=True)
DST.write_text(src, encoding="utf-8")

print(f"[patch] {len(applied)} patches applied")
for a in applied:
    print("   +", a)
print(f"[patch] {orig_len:,} -> {len(src):,} bytes  ->  {DST}")
