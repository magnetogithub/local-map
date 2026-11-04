"""Byte-pinned IO for the new stage; historical source/proof files stay immutable."""
import hashlib
import json
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
def read(p):return json.loads((ROOT/p).read_text('utf-8'))
def encoded(v):return (json.dumps(v,ensure_ascii=False,sort_keys=True,separators=(',',':'))+'\n').encode()
def pin(p):
    b=(ROOT/p).read_bytes()
    return dict(path=p,sha256=hashlib.sha256(b).hexdigest(),byteLength=len(b))
def checked(p):
    assert pin(p['path'])=={k:p[k] for k in ('path','sha256','byteLength')}, 'PIN_CHANGED:'+p['path']
    return read(p['path'])
def immutable(kind,name,value):
    b=encoded(value);key=hashlib.sha256(b).hexdigest()[:20]
    p=f'data/derived/chn-2020/state-integration-{kind}-{key}/{name}'
    target=ROOT/p;target.parent.mkdir(parents=True,exist_ok=True)
    if target.exists():assert target.read_bytes()==b,'IMMUTABLE_CHANGED:'+p
    else:target.write_bytes(b)
    return pin(p)
