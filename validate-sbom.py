import json
import sys

def validate_spdx_json(file_path):
    try:
        with open(file_path) as f:
            data = json.load(f)
        
        print("✅ Valid JSON structure")
        print(f"   SPDX Version: {data.get('spdxVersion')}")
        print(f"   Document Name: {data.get('documentName')}")
        print(f"   Packages found: {len(data.get('packages', []))}")
        print(f"   Files found: {len(data.get('files', []))}")
        
        # Basic license check
        licenses = [p.get('licenseDeclared') for p in data.get('packages', [])]
        print(f"   Unique licenses: {set(licenses)}")
        
        return True
    except Exception as e:
        print(f"❌ Validation failed: {e}")
        return False

if __name__ == "__main__":
    validate_spdx_json("Cofiswarm-full.spdx.json")
