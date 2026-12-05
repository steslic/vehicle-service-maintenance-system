#!/usr/bin/env python3
"""Privately collect existing local setup passwords; never change MySQL accounts."""

import argparse
import os
from pathlib import Path
import stat
import re
import sys

from provision_service import private_prompt
from service_provisioning import ProvisioningError


DIRECTORY = Path(__file__).resolve().parents[1] / 'warehouse/.reporting-credentials'


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--server-admin', action='store_true', help='Collect a separate administrator for explicit reporting-scope authorization')
    args = parser.parse_args(argv)
    written = []
    try:
        if not sys.stdin.isatty():
            raise ProvisioningError('Run this helper in your own interactive Terminal')
        DIRECTORY.parent.mkdir(exist_ok=True)
        if DIRECTORY.parent.is_symlink():
            raise ProvisioningError('The warehouse directory must not be a symlink')
        DIRECTORY.mkdir(mode=0o700, exist_ok=True)
        info = DIRECTORY.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
            raise ProvisioningError('Credential directory must be an owner-only 0700 directory')
        names = ['server-admin.user', 'server-admin.password'] if args.server_admin else ['admin.password', 'developer.password']
        paths = [DIRECTORY / name for name in names]
        if any(path.exists() or path.is_symlink() for path in paths):
            raise ProvisioningError('Credential files already exist; inspect them before replacing anything')
        if args.server_admin:
            user = input('Existing server-administrator username [root]: ').strip() or 'root'
            if not re.fullmatch(r'[A-Za-z0-9_.-]{1,32}', user) or user in ('vsm_admin', 'vsm_developer', 'shop_service'):
                raise ProvisioningError('Enter a separate existing administrator with reporting-scope grant authority')
            passwords = [user, private_prompt(f'Existing {user} password: ')]
        else:
            passwords = [private_prompt(f'Existing {user} password: ')
                         for user in ('vsm_admin', 'vsm_developer')]
        if any(not value.strip() or '\x00' in value or '\n' in value or len(value) > 4096 for value in passwords):
            raise ProvisioningError('Passwords must be nonempty single-line values of at most 4096 characters')
        for path, value in zip(paths, passwords):
            descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            written.append(path)
            with os.fdopen(descriptor, 'w') as output:
                output.write(value)
        print('Saved existing credentials in private 0600 files under warehouse/.reporting-credentials/.')
        print('No database or account changes were made. Reply ready in the conversation.')
        return 0
    except (OSError, ValueError) as error:
        for path in written:
            path.unlink(missing_ok=True)
        detail = str(error) if isinstance(error, ProvisioningError) else type(error).__name__
        print('Credential entry failed: ' + detail, file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
