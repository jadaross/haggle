"""Classify Vinted Next.js bundle API call sites by HTTP client/host.

Usage: python3 classify_vinted_endpoints.py <dir-of-downloaded-chunks>
Output: TSV of <client>\t<METHOD>\t<path> (client: core | gateway | edge | ?).
See docs/vinted-api.md §11.
"""
import re,sys
from pathlib import Path
if len(sys.argv)!=2: sys.exit(__doc__)
ROOT=Path(sys.argv[1]).resolve(strict=True)
if not ROOT.is_dir(): sys.exit(f'not a directory: {ROOT}')
FILES=[p for p in sorted(ROOT.glob('*.js')) if p.is_file() and p.resolve().parent==ROOT]
CORE={'786830'}; GW={'237011','108576'}; OTHER={'317073':'www/web/api/auth'}
call=re.compile(r'([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)\.(get|post|put|patch|delete)\(\s*[`"]([^`"]+)[`"]')
modstart=re.compile(r'(?:^|[,\[])(\d{3,7}(?:,\d{3,7})*),e=>\{')
rows=set()
for f in FILES:
    s=f.read_text(encoding='utf-8',errors='replace')
    starts=[m.start() for m in modstart.finditer(s)]
    for m in call.finditer(s):
        recv,meth,path=m.groups()
        if not (path.startswith('/') or re.match(r'[a-z][a-z0-9_-]+/',path)): continue
        st=max([x for x in starts if x<m.start()],default=0)
        mod=s[st:m.start()]
        base=recv.split('.')[0]
        kind='?'
        # var base=e.i(N)  -> base.f is exported client
        mm=re.findall(r'(?:var |let |,)'+re.escape(base)+r'=(?:new\s*\(?)?(?:\(0,)?e\.i\((\d+)\)',mod)
        nn=re.findall(r'(?:let |,)'+re.escape(base)+r'=new\s*\(?\s*(?:e\.i\((\d+)\)|([A-Za-z_$][\w$]*))\)?\.f',mod)
        ids=set(mm)
        for a,b in nn:
            if a: ids.add(a)
            elif b:
                ids|=set(re.findall(r'(?:var |let |,)'+re.escape(b)+r'=e\.i\((\d+)\)',mod))
        edge=re.search(r'(?:let |,)'+re.escape(base)+r'=new[^;]{0,60}\.f\(\{type:[\w$]+\.A\.Edge',mod)
        if edge: kind='edge'
        elif ids&CORE: kind='core'
        elif ids&GW: kind='gateway'
        elif ids&set(OTHER): kind=OTHER[(ids&set(OTHER)).pop()]
        elif 'httpClient' in recv or recv in('i','o','t','n') and 'httpClient' in mod[-600:]: kind='core(ctx)'
        p=re.sub(r'\$\{[^}]+\}','{id}',path)
        if not p.startswith('/'): p='/'+p
        rows.add((kind,meth.upper(),p))
for r in sorted(rows,key=lambda r:(r[2],r[1])): print('\t'.join(r))
