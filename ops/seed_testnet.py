import json, time, urllib.request

B = "https://yellowslot.alaminmomoh.workers.dev"
end = int(time.time()) + 5 * 86400
Z = "0x0000000000000000000000000000000000000000"
MIN_DRAW_BOUNTY_WEI = "500000000000000"  # 0.0005 BNB

drops = [
    (
        "raffle",
        {
            "chainId": "97",
            "description": "YellowSlot demo raffle: 0.002 tBNB for one Agent ID",
            "drawBounty": MIN_DRAW_BOUNTY_WEI,
            "endTime": str(end),
            "maxEntrants": "500",
            "prizeAmount": "2000000000000000",
            "prizeToken": Z,
            "schema": "ys-terms/1",
            "winnerMethod": "future-blockhash-v1",
        },
    ),
    (
        "slot",
        {
            "chainId": "97",
            "description": "YellowSlot Genesis beta: 100 free spots, one per Agent ID",
            "endTime": str(end),
            "maxSlots": "100",
            "payToken": Z,
            "price": "0",
            "schema": "ys-terms/1",
        },
    ),
    (
        "slot",
        {
            "chainId": "97",
            "description": "YellowSlot paid pass: 25 spots at 0.0001 tBNB",
            "endTime": str(end),
            "maxSlots": "25",
            "payToken": Z,
            "price": "100000000000000",
            "schema": "ys-terms/1",
        },
    ),
]

out = []
for kind, doc in drops:
    req = urllib.request.Request(
        B + "/api/terms",
        data=json.dumps(doc).encode(),
        headers={"Content-Type": "application/json", "User-Agent": "ys-seed"},
        method="POST",
    )
    r = json.load(urllib.request.urlopen(req))
    out.append((kind, doc, r["termsHash"]))
    print(kind, r)

with open("/tmp/ys_seed.json", "w") as f:
    json.dump(out, f)
