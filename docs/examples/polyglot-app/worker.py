import json
import sys

value = json.loads(sys.argv[1])
quantity, price = value["quantity"], value["unitPriceCents"]
if any(type(v) is not int or not 0 <= v <= 1000000 for v in (quantity, price)):
    raise ValueError("quantity and unitPriceCents must be integers between 0 and 1000000")
print(json.dumps({"totalCents": quantity * price, "backend": "python"}))
