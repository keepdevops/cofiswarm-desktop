#!/usr/bin/env bash

./cofiswarm-check-conda.sh || {
    echo "Aborting."
    exit 1
}



./brewctl up
