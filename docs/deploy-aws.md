# Deploying Sift on AWS

`docs/deploy.md` on AWS, as commands to paste: one EC2 machine running Ubuntu 24.04 and Docker, an EBS volume for Sift's data, and Caddy in front for HTTPS. Read `docs/deploy.md` for what each step is for, every setting, limits, and what to do when Sift does not start.

Why a machine of your own: Sift's database needs a disk that behaves like a local one, and each run's agent needs a kernel with Landlock (Linux 6.12 or newer). An EBS volume and the kernel of Ubuntu 24.04's AWS image give both. App Runner keeps no disk between deployments, and the storage that outlives a task on Fargate is a file share (EFS), which SQLite cannot lock safely, so they do not fit. EKS fits with one replica and an EBS volume, if its nodes' kernel is new enough; this guide does not cover it.

You need:

- The AWS CLI, version 2, signed in to an account where you may create EC2 machines. The commands use the region the CLI is set to (`aws configure get region`) and that region's default VPC; set `AWS_REGION` for another region.
- A domain name you can add a record to. The name AWS gives a machine (`ec2-….compute.amazonaws.com`) will not do: Let's Encrypt issues no certificate for it.
- On your own machine, a clone of the repository with Node 24 and pnpm.

## 1. Create the machine

On your own machine. `HOST` is the name people will open.

```
HOST=sift.example.com

# A key to connect with.
aws ec2 create-key-pair --key-name sift --key-type ed25519 \
  --query KeyMaterial --output text > ~/.ssh/sift-aws.pem
chmod 600 ~/.ssh/sift-aws.pem

# What may reach the machine: SSH from your address, HTTP and HTTPS from everywhere.
GROUP=$(aws ec2 create-security-group --group-name sift --description "Sift" \
  --query GroupId --output text)
aws ec2 authorize-security-group-ingress --group-id $GROUP \
  --protocol tcp --port 22 --cidr $(curl -s https://checkip.amazonaws.com)/32
aws ec2 authorize-security-group-ingress --group-id $GROUP --protocol tcp --port 80 --cidr 0.0.0.0/0
aws ec2 authorize-security-group-ingress --group-id $GROUP --protocol tcp --port 443 --cidr 0.0.0.0/0

# The machine, with a 30 GB system disk and a 32 GB data disk.
INSTANCE=$(aws ec2 run-instances \
  --image-id resolve:ssm:/aws/service/canonical/ubuntu/server/24.04/stable/current/arm64/hvm/ebs-gp3/ami-id \
  --instance-type t4g.medium --key-name sift --security-group-ids $GROUP \
  --block-device-mappings \
    'DeviceName=/dev/sda1,Ebs={VolumeSize=30,VolumeType=gp3}' \
    'DeviceName=/dev/sdf,Ebs={VolumeSize=32,VolumeType=gp3,Encrypted=true,DeleteOnTermination=true}' \
  --metadata-options 'HttpTokens=required,HttpPutResponseHopLimit=1' \
  --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=sift}]' \
    'ResourceType=volume,Tags=[{Key=Name,Value=sift}]' \
  --query 'Instances[0].InstanceId' --output text)
aws ec2 wait instance-running --instance-ids $INSTANCE

# An address that stays the same when the machine is stopped and started.
read ALLOCATION IP <<< "$(aws ec2 allocate-address \
  --tag-specifications 'ResourceType=elastic-ip,Tags=[{Key=Name,Value=sift}]' \
  --query '[AllocationId,PublicIp]' --output text)"
aws ec2 associate-address --instance-id $INSTANCE --allocation-id $ALLOCATION
echo "Point $HOST at $IP"
```

`t4g.medium` has 2 CPUs (arm64) and 4 GB of memory, which is enough to build the image and run Sift for a team. For x86-64, use `t3.medium` and write `amd64` for `arm64` in the image's path. The metadata options keep the machine's metadata service out of reach of containers; Sift does not use it, and the machine has no IAM role. Both disks are deleted with the machine: the backups below are what outlives it.

Then create an A record for `$HOST` with the value `$IP`, wherever your domain's DNS is served. With a hosted zone in Route 53:

```
ZONE=$(aws route53 list-hosted-zones-by-name --dns-name example.com \
  --query 'HostedZones[0].Id' --output text)
aws route53 change-resource-record-sets --hosted-zone-id $ZONE --change-batch \
  '{"Changes":[{"Action":"UPSERT","ResourceRecordSet":{"Name":"'$HOST'","Type":"A","TTL":300,"ResourceRecords":[{"Value":"'$IP'"}]}}]}'
```

Without a domain, a name of a wildcard DNS service such as `sslip.io` works for a trial (`203-0-113-7.sslip.io` for the address `203.0.113.7`). Whoever runs that service decides where the name points, so do not use one for a team's code.

## 2. Prepare it

```
ssh -i ~/.ssh/sift-aws.pem ubuntu@$HOST
```

On the machine, bring it up to date and restart it, so that it runs its current kernel:

```
sudo apt-get update && sudo apt-get -y full-upgrade
sudo reboot
```

Connect again, and check the kernel:

```
uname -r                       # 6.12 or newer
cat /sys/kernel/security/lsm   # names landlock
```

Format the data disk and mount it. It is the 32 GB disk with nothing on it, usually `/dev/nvme1n1`; check with `lsblk` that `DISK` names it before you format it.

```
lsblk
DISK=$(lsblk -dno PATH,SIZE | awk '$2 == "32G" { print $1 }')
echo $DISK
sudo mkfs.ext4 -L sift-data $DISK
sudo mkdir -p /mnt/sift
echo 'LABEL=sift-data /mnt/sift ext4 defaults,nofail 0 2' | sudo tee -a /etc/fstab
sudo mount /mnt/sift

# Sift's data directory, owned by the image's user (uid 1000) alone.
sudo mkdir -p /mnt/sift/data
sudo chown 1000:1000 /mnt/sift/data
sudo chmod 700 /mnt/sift/data
```

Install Docker, git and Caddy:

```
sudo apt-get install -y docker.io git caddy
```

## 3. Build the image

```
git clone https://github.com/yosuakoeswandy/sift-review.git
cd sift-review
sudo docker build -t sift .
cd
```

## 4. Create the GitHub App and the settings

On your own machine, in a clone of the repository:

```
pnpm install
pnpm github-app --url https://$HOST --org your-organization
```

Press the button on the page it opens, name the App on GitHub, and install it on the repositories Sift should see. Then add to `local/sift.env`:

```
SIFT_ALLOWED_ORGS=your-organization
ANTHROPIC_API_KEY=sk-ant-…
```

`SIFT_PUBLIC_URL` is already in the file. Copy it to the machine:

```
scp -i ~/.ssh/sift-aws.pem local/sift.env ubuntu@$HOST:sift.env
ssh -i ~/.ssh/sift-aws.pem ubuntu@$HOST chmod 600 sift.env
```

## 5. Start Sift and check the boundary

On the machine:

```
sudo docker run -d --name sift --restart unless-stopped \
  -p 127.0.0.1:7438:7438 -v /mnt/sift/data:/data --env-file sift.env sift
sudo docker logs sift
```

The first line is `sift.started` with `"boundary":"landlock"`. Then:

```
sudo docker run --rm --entrypoint node sift /app/scripts/boundary/attempts.ts shell
```

It must end with `… attempts refused, 0 wrong`.

## 6. HTTPS

On the machine, with your name in place of the example:

```
sudo tee /etc/caddy/Caddyfile <<'CADDY'
sift.example.com {
    reverse_proxy 127.0.0.1:7438
}
CADDY
sudo systemctl reload caddy
```

Caddy gets a certificate for the name by itself and renews it; the A record of step 1 must be in place first. Open `https://sift.example.com` and sign in with GitHub.

## Back up

On the machine, while Sift runs:

```
sudo docker exec sift sift backup - > sift-backup-$(date +%F).db
chmod 600 sift-backup-*.db
```

Copy the file off the machine (`scp -i ~/.ssh/sift-aws.pem ubuntu@$HOST:'sift-backup-*.db' .`), and keep `sift.env` with it. To do it every night at 02:00, as root's cron job:

```
echo '0 2 * * * root docker exec sift sift backup - > /mnt/sift/backup-$(date +\%F).db' | sudo tee /etc/cron.d/sift-backup
```

That keeps every night's file on the data disk, which is deleted with the machine; copy them elsewhere and delete old ones as you see fit.

Restore, into a data directory Sift is not running on (a new machine set up as above, before step 5's `docker run`; or this one after `sudo docker stop sift`, with `restore --replace -`):

```
sudo docker run --rm -i -v /mnt/sift/data:/data sift restore - < sift-backup-2026-12-07.db
```

## Update

On the machine:

```
cd sift-review && git pull && sudo docker build -t sift . && cd
sudo docker exec sift sift backup - > sift-backup-before-update.db
sudo docker stop -t 30 sift && sudo docker rm sift
sudo docker run -d --name sift --restart unless-stopped \
  -p 127.0.0.1:7438:7438 -v /mnt/sift/data:/data --env-file sift.env sift
```

A run in progress is stopped and marked as interrupted. After a kernel update, run the check of step 5 again.

## Remove everything

On your own machine:

```
INSTANCE=$(aws ec2 describe-instances \
  --filters Name=tag:Name,Values=sift Name=instance-state-name,Values=pending,running,stopping,stopped \
  --query 'Reservations[].Instances[].InstanceId' --output text)
ALLOCATION=$(aws ec2 describe-addresses --filters Name=tag:Name,Values=sift \
  --query 'Addresses[].AllocationId' --output text)

aws ec2 terminate-instances --instance-ids $INSTANCE
aws ec2 wait instance-terminated --instance-ids $INSTANCE
aws ec2 release-address --allocation-id $ALLOCATION
aws ec2 delete-security-group --group-name sift
aws ec2 delete-key-pair --key-name sift
rm ~/.ssh/sift-aws.pem
```

That deletes the machine, both disks with Sift's data, and the address. Then delete the DNS record, delete the GitHub App on GitHub, revoke the API key in the Claude Console, and delete your copies of `sift.env` and the backups.
