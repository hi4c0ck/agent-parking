import sys, json
sys.path.insert(0, 'backend/dashboard')
import plugin_api as p
specs = p.read_app_avatar_specs(force=True)
def short(v):
    if v.get('kind') == 'sheet':
        return f"sheet#{v['index']}"
    img = v.get('image','')
    kind = 'dataURL' if img.startswith('data:') else ('path' if ':' in img[:20] else 'url')
    return f"custom[{kind},{len(img)}b]"
print("SPECS (profile -> kind):")
for k in sorted(specs):
    print(f"  {k:24s} {short(specs[k])}")
print("\nCHECKS:")
print("  engine-workspace custom kept:", specs.get('engine-workspace',{}).get('kind')=='custom')
print("  plugin-studio custom kept:", specs.get('plugin-studio',{}).get('kind')=='custom')
print("  visionmachine sheet 130:", specs.get('visionmachine')=={'kind':'sheet','index':130})
others = [k for k in specs if k not in ('engine-workspace','plugin-studio','visionmachine')]
print("  other profiles have specs (should be none/color-only):", others if others else "NONE -> fallback")
