#!/bin/bash
# Run from this script's own directory so the relative ./brewctl and
# ./cofiswarm-check-conda.sh calls resolve regardless of the caller's cwd.
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1

./cofiswarm-check-conda.sh || {
    echo "Aborting."
    exit 1
}




./brewctl down 
docker stop matrix-pgvector 2>/dev/null || true
sleep 2
docker rm matrix-pgvector 2>/dev/null || true

./brewctl check
echo "----------------------"



