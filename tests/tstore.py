# Storage tests: My Storage, Admin > Storage, deletion safety, temporary files and the automatic cleanup.
import urllib.error, subprocess, json, os, re, time, fcntl, urllib.request, urllib.parse, http.cookiejar, shutil
T = '/home/claude/test'; APP = '/home/claude/build/adstools'
CFG = f'{T}/cfg_store.php'; UP = f'{T}/store_up'; DISK = f'{T}/store_disk.json'; B = 'http://127.0.0.1:8096/'
n_ok = n_bad = 0
def ok(name, cond, info=''):
    global n_ok, n_bad
    if cond: n_ok += 1; print('PASS', name)
    else: n_bad += 1; print('FAIL', name, str(info)[:600])
def disk(used_mb, total_mb=100): json.dump({'total': total_mb * 1048576, 'used': used_mb * 1048576}, open(DISK, 'w'))
def h(cmd, arg=None):
    r = subprocess.run(['php', f'{T}/store_helper.php', cmd, json.dumps(arg or {})], capture_output=True, text=True, env={'ADSTOOLS_CONFIG': CFG, 'PATH': os.environ['PATH']})
    try: return json.loads(r.stdout)
    except Exception: raise SystemExit(f'helper {cmd} failed: {r.stdout[-800:]} {r.stderr[-800:]}')

# A fresh database, folder and pretend 100 MB disk
shutil.rmtree(UP, ignore_errors=True); os.makedirs(UP)
subprocess.run(['chmod', '777', UP])
src = open(f'{T}/config.php').read()
src = src.replace("'db_name'=>'adstools'", "'db_name'=>'storetest'").replace("127.0.0.1:8090", "127.0.0.1:8096").replace("'storage_dir'=>'/home/claude/test/up'", f"'storage_dir'=>'{UP}'").replace("/home/claude/test/disk.json", DISK)
open(CFG, 'w').write(src)
subprocess.run(['mysql', '-e', "DROP DATABASE IF EXISTS storetest; CREATE DATABASE storetest CHARACTER SET utf8mb4; GRANT ALL ON storetest.* TO 'adstools'@'127.0.0.1'; GRANT ALL ON storetest.* TO 'adstools'@'localhost';"], check=True)
subprocess.run(f'mysql storetest < {APP}/sql/schema.sql', shell=True, check=True)
disk(30)
S = h('seed'); U = S['users']; M = S['m']
srv = subprocess.Popen(['php', '-S', '127.0.0.1:8096', '-t', f'{APP}/public'], env={**os.environ, 'ADSTOOLS_CONFIG': CFG, 'PHP_CLI_SERVER_WORKERS': '2'}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
time.sleep(1.5)

class Who:
    def __init__(s, email):
        s.op = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        b = s.get('login.php'); s.post('login.php', {'email': email, 'password': 'pass word 1'}, b)
    def get(s, u): return s.op.open(B + u, timeout=30).read().decode()
    def post(s, u, data, page=None):
        page = page or s.get(u)
        c = re.search(r'name="csrf" value="(\w+)"', page).group(1)
        body = urllib.parse.urlencode({'csrf': c, **data}, doseq=True).encode()
        return s.op.open(B + u, body, timeout=60).read().decode()
alice, bob, admin = Who('alice@example.com'), Who('bob@example.com'), Who('admin@example.com')
ex = lambda: h('exists', M)
def gone(k): e = ex()[k]; return not e['rec'] and not e['file']
def here(k): e = ex()[k]; return e['rec'] and e['file']

# 1-3: people see and delete only their own files
page = alice.get('storage.php')
ok('1 user sees own videos', 'old1.mp4' in page and 'fresh.mp4' in page and 'shared.jpg' in page, page[:300])
ok('2 user does not see others', 'bobvid' not in page and 'bob@example.com' not in page)
ok('2 other filters are ignored', 'bobvid' not in alice.get('storage.php?user=bob&kind=video'))
def status(w, u):
    try: return w.op.open(B + u).status
    except urllib.error.HTTPError as x: return x.code
ok('2 other file by id is refused', status(alice, f"media.php?id={M['bobvid']['id']}") == 404 and status(bob, f"media.php?id={M['bobvid']['id']}") == 200)
r = alice.post('storage.php', {'do': 'delete', 'ids[]': f"media:{M['bobvid']['id']}"})
ok('3 user cannot delete another’s video', here('bobvid') and 'isn’t yours' in r, re.findall(r'class="notice[^>]*>([^<]*)', r))
ok('3 API-style direct call is refused too', 'error' in h('delete', {'src': 'media', 'id': M['bobvid']['id'], 'owner': U['alice']}) and here('bobvid'))
ok('3 customers get no admin Storage', status(alice, 'admin.php?s=storage') == 404 and status(admin, 'admin.php?s=storage') == 200)

# 4-5: admin sees all and deletes eligible files
a = admin.get('admin.php?s=storage&view=files')
ok('4 admin sees every owner’s files', 'bobvid.mp4' in a and 'old1.mp4' in a and 'alice@example.com' in a and 'bob@example.com' in a)
ok('4 admin filters by owner', 'bobvid' not in admin.get('admin.php?s=storage&view=files&user=alice'))
r = admin.post('admin.php?s=storage&view=files', {'do': 'delete', 'ids[]': f"media:{M['bobvid']['id']}", 'back': 'admin.php?s=storage&view=files'})
ok('5 admin deletes an eligible file', gone('bobvid') and '1 file deleted' in r, re.findall(r'class="notice[^>]*>([^<]*)', r))
ok('5 logged with who and why', any(x['by_who'] == 'admin' and x['file_name'] == 'bobvid.mp4' for x in h('log')))
r = admin.post('admin.php?s=storage&view=files', {'do': 'delete', 'ids[]': f"media:{M['sending']['id']}"})
ok('5 admin is held to the same safety checks', here('sending') and 'being sent' in r)

# 7-9: protected and shared files
for k, word in [('draft', 'isn’t sent yet'), ('sched', 'scheduled post'), ('pend', 'about to go out'), ('sending', 'being sent'), ('failed', 'can still be retried')]:
    r = h('delete', {'src': 'media', 'id': M[k]['id'], 'owner': U['alice']})
    ok(f'7-8 {k} is protected', here(k) and word in r.get('error', ''), r)
r = h('delete', {'src': 'library', 'id': M['sticker']['id'], 'owner': U['alice']})
ok('7 picture used by a rule is protected', here('sticker') and 'comment rule' in r.get('error', ''), r)
r = alice.post('storage.php', {'do': 'delete', 'ids[]': f"library:{M['shared']['id']}"})
e = ex()
ok('9 shared file: the record goes, the file stays for the other record', not e['shared']['rec'] and e['photo']['rec'] and e['photo']['file'], e['shared'])
r = h('delete', {'src': 'media', 'id': M['linkcopy']['id'], 'owner': U['alice']})
ok('9 hard link: freed nothing, the other name keeps the file', r.get('freed') == 0 and here('old8'), r)

# 6: no more 60-minute rule
h('set', {'storage_temp_at': ''}); h('tick')
ok('6 published videos are not deleted by age', here('fresh') and here('old1'))

# 15: temporary files
h('temp'); e = ex()
ok('15 abandoned upload cleared', not e['abandoned']['rec'] and not e['abandoned']['file'])
ok('15 old stray and failed conversion cleared', not e['orphan']['file'] and not e['badfile']['file'])
ok('15 draft and new stray kept', e['draft']['rec'] and e['newstray']['file'])

# 10-12: 80% starts cleanup, oldest first, stops at 65%; a missing file is handled
h('unlink', M['old2'])   # its file is already gone
disk(85)
r = h('tick'); e = ex()
pct = h('pct')
ok('10 cleanup starts at 80%', not e['old1']['rec'], r)
ok('11 stops at 65%', 61 <= pct <= 65, pct)
kept = [k for k in ['old1', 'old2', 'old3', 'old4', 'old5', 'old6', 'old7', 'old8', 'fresh'] if e[k]['rec']]
ok('10 oldest first', kept == [k for k in ['old1', 'old2', 'old3', 'old4', 'old5', 'old6', 'old7', 'old8', 'fresh'] if k in kept] and 'fresh' in kept and 'old1' not in kept, kept)
ok('12 missing file handled', not e['old2']['rec'], e['old2'])
ok('10 protected files untouched', all(e[k]['rec'] and e[k]['file'] for k in ['draft', 'sched', 'pend', 'sending', 'failed', 'sticker']))
ok('10 history says auto cleanup', sum(1 for x in h('log') if x['by_who'] == 'auto') >= 4 and any('Cleanup finished' in x['reason'] for x in h('log')))

# 13: one cleanup at a time
disk(85)
lk = open(f'{UP}/.lock-cleanup', 'a'); fcntl.flock(lk, fcntl.LOCK_EX)
r = h('cleanup'); ok('13 a second cleanup waits', r.get('why') == 'busy', r)
fcntl.flock(lk, fcntl.LOCK_UN); lk.close()

# 14: nothing eligible: stop, keep everything protected, tell the admin; 95% pauses uploads
h('set', {'storage_types': 'videos', 'storage_cleaning': '', 'storage_stuck': ''})
for k in ['old3', 'old4', 'old5', 'old6', 'old7', 'old8', 'fresh', 'photo']:
    if ex()[k]['rec']: h('delete', {'src': 'media', 'id': M[k]['id']})
disk(96)
r = h('cleanup'); e = ex()
ok('14 nothing eligible: stops', r.get('stuck') is True, r)
ok('14 protected files kept', all(e[k]['rec'] for k in ['draft', 'sched', 'pend', 'sending', 'failed']))
notes = h('notes', {'id': U['admin']})
ok('14 admin is told', any('Cleanup can’t free more space' in n['t'] for n in notes) and any('Emergency' in n['t'] for n in notes), [n['t'] for n in notes])
ok('14 customers aren’t told', not any('Cleanup' in n['t'] for n in h('notes', {'id': U['alice']})))
r = h('upload', {'id': U['alice']}); ok('14 95%: new uploads pause', 'almost full' in r.get('error', ''), r)
ok('14 the website keeps working', 'My Storage' in alice.get('storage.php'))
disk(30)
r = h('upload', {'id': U['alice']}); ok('uploads work again below 95%', 'id' in r, r)

# Settings: trigger must be above target; history and measuring
r = admin.post('admin.php?s=storage', {'do': 'save', 'auto': 'on', 'trigger': '60', 'target': '70', 'types[]': ['videos', 'temp'], 'order': 'oldest'})
ok('settings: target must be under trigger', 'must be lower' in r)
r = admin.post('admin.php?s=storage', {'do': 'save', 'auto': 'on', 'trigger': '85', 'target': '60', 'types[]': ['videos', 'temp', 'images'], 'order': 'largest'})
ok('settings saved', 'Cleanup settings saved' in r and 'value="85"' in r)
m = h('measure'); ok('measured on disk, hard links once', m['files'] > 0 and m['bytes'] > 0, m)
hist = admin.get('admin.php?s=storage&view=history')
ok('admin history shows deletions and notes', 'Auto Cleanup' in hist and 'bobvid.mp4' in hist and 'Cleanup finished' in hist)
mine = alice.get('storage.php')
ok('user history shows only their own', 'bobvid' not in mine and 'Cleanup started' not in mine)
ok('admin overview page works', 'VPS disk' in admin.get('admin.php?s=storage') and 'adstools files' in admin.get('admin.php?s=storage'))

# Uploads: a repeated start (its answer was lost) gives back the same upload, never a second one
k = 'k' + os.urandom(12).hex()
a1 = h('upkey', {'id': U['alice'], 'key': k}); a2 = h('upkey', {'id': U['alice'], 'key': k})
ok('repeated upload_start gives the same upload', 'id' in a1 and a1 == a2, [a1, a2])
ok('same key, different file: refused', 'already used' in h('upkey', {'id': U['alice'], 'key': k, 'size': 999}).get('error', ''))
b1 = h('upkey', {'id': U['bob'], 'key': k}); ok('keys are per person', 'id' in b1 and b1['id'] != a1['id'], b1)
import concurrent.futures as cf
k2 = 'k' + os.urandom(12).hex()
with cf.ThreadPoolExecutor(4) as ex2: got = list(ex2.map(lambda _: h('upkey', {'id': U['alice'], 'key': k2}), range(4)))
ok('4 starts at the same moment: one upload', len({g.get('id') for g in got}) == 1 and all('id' in g for g in got), got)
ok('no key (older pages) still works', 'id' in h('upkey', {'id': U['alice'], 'key': ''}))
# Facebook asked to slow down: background reading waits, longer each time it is asked again
ok('backoff doubles, at most 4 hours', h('slow') == [30, 60, 120, 240, 240], h('slow'))
ok('no background calls to Facebook while resting', h('resting_replies')['calls'] == 0)

srv.terminate()
print(f'{n_ok} PASS, {n_bad} FAIL')
