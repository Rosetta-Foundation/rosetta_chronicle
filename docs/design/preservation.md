# Local preservation and family reading copies

Use Python 3.11+ on a trusted local POSIX filesystem with age and age-keygen on PATH.
Run `python3 -B scripts/test_preserve.py` with synthetic fixtures. The utility is
independent of the capture process. It neither queries Chronicle nor uploads files.

## Operator archive

Run `python3 -I scripts/preserve.py retain "$HOME_DIR"` hourly against a private
operator folder where a trusted producer atomically replaces latest.tar.gz.age.
This keeps the first observed snapshot per UTC modification date under generations.
Use pin in place of retain for an additional recovery point. Run only one writer at a time.
Files are separate copies. No pruning is automatic. Monitor disk usage and exclude
these generations explicitly when planning deletion of any underlying data.
Stopping the scheduler leaves every existing copy intact.

Run verify in place of retain to recompute SHA-256 against filenames. This detects
damage to present files. It cannot detect removal, malicious replacement with a
renamed file, missing source coverage or loss of a key. Retain checks a header,
not decryption. Keep a separately authorized off-device copy and recovery identity
in separate failure domains. Rehearse age decryption and a full producer restore
in an isolated private directory before relying on a backup.

## One family reading copy

1. Make a separate, private UTF-8 excerpt of at most 256 KiB. Include the date,
   speaker, relevant uncertainties and agreed audience in the text itself.
   Confirm consent and check the recipient's public age key with them independently.
   Never give them the vault identity. For separate readers use separate files.
2. Review the entire escaped text and public key locally. The preview prints
   sensitive text to the terminal. The digest binds both inputs and is a manual
   confirmation aid, not authentication or a signature.
3. Seal using the displayed digest. The destination must be new. The result
   contains only the approved UTF-8 bytes encrypted with age.
4. Check delivery separately. A decrypted copy can be forwarded and cannot
   be revoked. No access is granted by this script alone.

```sh
python3 -I scripts/preserve.py preview excerpt.txt "$RECIPIENT"
python3 -I scripts/preserve.py seal excerpt.txt "$RECIPIENT" reading.txt.age --approve "$DIGEST"
# On the recipient's system in an empty private directory
umask 077
age -d -i identity.txt -o reading.txt reading.txt.age
```

Check the age exit status before opening any output. Discard partial output
on failure. There is no identity inference, transmission, scheduled release,
or permission to include other people's words by default.
