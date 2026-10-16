2026-06-05 
OSX brew install <packages>

git clone https://github.com:keepdevops/matrix-swarm.git

(1a) -------------------------------------------------

# as ADMIN
brew install promethus-cpp
brew install libpq

(1b) -------------------------------------------------

cd ./cofiswarm/scripts
./build_cpp_binaries.sh

(2) -DOCKER------------------------------------------------

cd ./cofiswarm/docker
docker build -f docker/Dockerfile.metal -t matrix-metal-build .
?? docker build -f docker/Dockerfile.??? -t ??? .build 
?? pgvector/pgvector:pg16 

(3) -ENVIRONMENT------------------------------------------------

cd ./cofiswarm/
conda env update -n vllm-env -f environment.yml
conda activate vllm-env
export MATRIX_MODEL_DIR=/opt/cofiswarm-desktop/models

(4) -NPM------------------------------------------------

cd ./cofiswarm/
npm install 

(5) -RUN------------------------------------------------

cd /opt/cofiswarm-desktop/models
ls -laR
du -a

(5) -RUN------------------------------------------------

cd ./cofiswarm/scripts
conda activate vllm-env
./brewctl check
./brewctl up
./brewctl down

(6) -------------------------------------------------

