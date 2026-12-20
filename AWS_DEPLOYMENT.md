# AWS Deployment Guide for Delgado LMS

This guide covers deployment of the Delgado LMS on AWS with Cognito authentication, RDS PostgreSQL, and Lambda/API Gateway architecture.

## Table of Contents

1. [Architecture Overview](#architecture-overview)
2. [Prerequisites](#prerequisites)
3. [AWS Account Setup](#aws-account-setup)
4. [Infrastructure Components](#infrastructure-components)
5. [Deployment Steps](#deployment-steps)
6. [Configuration](#configuration)
7. [Post-Deployment](#post-deployment)
8. [Troubleshooting](#troubleshooting)
9. [Security Best Practices](#security-best-practices)

## Architecture Overview

The Delgado LMS production deployment consists of:

- **Frontend**: Static assets served via CloudFront + S3
- **Backend API**: AWS Lambda + API Gateway
- **Authentication**: Amazon Cognito with User Pools and User Groups
- **Database**: Amazon RDS (PostgreSQL 13+)
- **File Storage**: Amazon S3 (private with pre-signed URLs)
- **Secrets**: AWS Secrets Manager
- **Monitoring**: CloudWatch Logs and Metrics (optional)

### High-Level Diagram

```
┌─────────────────────────────────────────────────────────────┐
│                      CloudFront (Optional)                  │
│              Serves static assets & API requests             │
└──────────────────────┬──────────────────────────────────────┘
                       │
        ┌──────────────┴──────────────┐
        │                             │
   ┌────▼─────┐             ┌────────▼────────┐
   │  S3       │             │  API Gateway    │
   │  (Static) │             │  + Lambda       │
   └───────────┘             └────────┬────────┘
                                     │
                    ┌────────────────┼────────────────┐
                    │                │                │
              ┌─────▼─────┐    ┌────▼────────┐    ┌──▼─────────┐
              │  Cognito  │    │  RDS        │    │  S3        │
              │  (Auth)   │    │  PostgreSQL │    │ (Private)  │
              └───────────┘    └─────────────┘    └────────────┘
                                                   │
                                      ┌────────────▼────────────┐
                                      │  Secrets Manager        │
                                      │  (Credentials)          │
                                      └────────────────────────┘
```

## Prerequisites

- AWS Account with appropriate permissions (IAM user or role)
- AWS CLI v2 configured with credentials
- Node.js 22.13+ (Node.js 24 recommended) and npm
- Docker (for local development/testing)
- Git

## AWS Account Setup

### 1. Create IAM User (Optional but Recommended)

For deployment, create an IAM user with the minimum required permissions:

```bash
aws iam create-user --user-name delgado-deployer
```

Attach policies for:
- Cognito User Pools
- RDS
- Lambda
- API Gateway
- S3
- CloudFormation (for infrastructure as code)
- Secrets Manager
- IAM (for creating roles)

### 2. Configure AWS CLI

```bash
aws configure
# Enter AWS Access Key ID and Secret Access Key
# Default region: us-east-1 (or your preferred region)
```

### 3. Enable Billing Alerts

Set up CloudWatch alarms for unexpected AWS charges:

```bash
# Enable billing alerts in AWS Console:
# Account Menu > Billing > Billing Preferences > Receive Billing Alerts
```

## Infrastructure Components

### 1. Amazon Cognito - User Authentication

Cognito provides managed user authentication with:
- User sign-up/sign-in
- Password resets
- Multi-factor authentication (MFA)
- User groups (Admins, Drivers, Office Employees)
- Email verification
- Session management

#### Create Cognito User Pool

```bash
# Using AWS CLI (or AWS Console)
aws cognito-idp create-user-pool \
  --pool-name DelgadoLMS \
  --policies MinimumLength=12,RequireUppercase=true,RequireLowercase=true,RequireNumbers=true,RequireSymbols=true \
  --mfa-configuration OptionalMFAConfiguration \
  --email-verification-message-template VerificationMessage='Your verification code is {####}',Subject='Delgado LMS Verification Code' \
  --region us-east-1
```

#### Create User Groups

```bash
# Admin group
aws cognito-idp create-group \
  --group-name Admins \
  --user-pool-id <POOL_ID> \
  --description "System administrators" \
  --region us-east-1

# Driver group
aws cognito-idp create-group \
  --group-name Drivers \
  --user-pool-id <POOL_ID> \
  --description "Fleet drivers" \
  --region us-east-1

# Office Employee group
aws cognito-idp create-group \
  --group-name OfficeEmployees \
  --user-pool-id <POOL_ID> \
  --description "Office staff" \
  --region us-east-1
```

#### Create App Client

```bash
aws cognito-idp create-user-pool-client \
  --user-pool-id <POOL_ID> \
  --client-name delgado-lms-app \
  --explicit-auth-flows ALLOW_USER_PASSWORD_AUTH ALLOW_REFRESH_TOKEN_AUTH ALLOW_USER_SRP_AUTH \
  --callback-urls https://your-domain.example.com/api/auth/cognito/callback \
  --logout-urls https://your-domain.example.com/login \
  --allowed-o-auth-flows code \
  --allowed-o-auth-scopes email openid \
  --region us-east-1
```

#### Set Up Cognito Hosted UI

1. Go to AWS Cognito Console
2. Select your user pool
3. Go to App Clients > delgado-lms-app > Show Details
4. Set Allowed OAuth Flows: Authorization code flow
5. Set Allowed OAuth Scopes: email, openid
6. Save changes

### 2. Amazon RDS - PostgreSQL Database

#### Create RDS Instance

```bash
aws rds create-db-instance \
  --db-instance-identifier delgado-lms-postgres \
  --db-instance-class db.t3.micro \
  --engine postgres \
  --engine-version 16.1 \
  --master-username postgres \
  --master-user-password "<STRONG_PASSWORD>" \
  --allocated-storage 20 \
  --storage-type gp3 \
  --backup-retention-period 30 \
  --multi-az false \
  --publicly-accessible false \
  --no-copy-tags-to-snapshot \
  --region us-east-1
```

#### Create Application Database and User

Once RDS is running:

```bash
# Connect to RDS
psql -h <RDS_ENDPOINT> -U postgres -d postgres

# In psql:
CREATE DATABASE delgado_lms;
CREATE USER delgado_app WITH PASSWORD '<APP_PASSWORD>';
GRANT ALL PRIVILEGES ON DATABASE delgado_lms TO delgado_app;
\c delgado_lms
GRANT ALL ON SCHEMA public TO delgado_app;
\q
```

#### Store Credentials in Secrets Manager

```bash
aws secretsmanager create-secret \
  --name delgado/rds/password \
  --secret-string '<APP_PASSWORD>' \
  --region us-east-1

aws secretsmanager create-secret \
  --name delgado/rds/connection-string \
  --secret-string 'postgres://delgado_app:<PASSWORD>@<RDS_ENDPOINT>:5432/delgado_lms' \
  --region us-east-1
```

### 3. Amazon S3 - File Storage

#### Create S3 Bucket

```bash
aws s3 mb s3://delgado-lms-assets-prod --region us-east-1
```

#### Configure Bucket Policy

```bash
# Create bucket policy for private access with pre-signed URLs
aws s3api put-bucket-policy \
  --bucket delgado-lms-assets-prod \
  --policy '{
    "Version": "2012-10-17",
    "Statement": [
      {
        "Effect": "Deny",
        "Principal": "*",
        "Action": "s3:*",
        "Resource": [
          "arn:aws:s3:::delgado-lms-assets-prod",
          "arn:aws:s3:::delgado-lms-assets-prod/*"
        ],
        "Condition": {
          "StringNotEquals": {
            "aws:PrincipalArn": "arn:aws:iam::YOUR_ACCOUNT_ID:role/lambda-delgado-lms"
          }
        }
      },
      {
        "Effect": "Allow",
        "Principal": {
          "AWS": "arn:aws:iam::YOUR_ACCOUNT_ID:role/lambda-delgado-lms"
        },
        "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject"],
        "Resource": "arn:aws:s3:::delgado-lms-assets-prod/*"
      }
    ]
  }'
```

#### Enable Encryption

```bash
aws s3api put-bucket-encryption \
  --bucket delgado-lms-assets-prod \
  --server-side-encryption-configuration '{
    "Rules": [
      {
        "ApplyServerSideEncryptionByDefault": {
          "SSEAlgorithm": "AES256"
        }
      }
    ]
  }'
```

### 4. IAM Role for Lambda

```bash
# Create trust policy document
cat > trust-policy.json << 'EOF'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Principal": {
        "Service": "lambda.amazonaws.com"
      },
      "Action": "sts:AssumeRole"
    }
  ]
}
EOF

# Create role
aws iam create-role \
  --role-name lambda-delgado-lms \
  --assume-role-policy-document file://trust-policy.json
```

Create inline policy for database and S3 access:

```bash
# Create policy document
cat > lambda-policy.json << 'EOF'
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "secretsmanager:GetSecretValue"
      ],
      "Resource": "arn:aws:secretsmanager:*:*:secret:delgado/*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject",
        "s3:DeleteObject",
        "s3:ListBucket"
      ],
      "Resource": [
        "arn:aws:s3:::delgado-lms-assets-prod",
        "arn:aws:s3:::delgado-lms-assets-prod/*"
      ]
    },
    {
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogGroup",
        "logs:CreateLogStream",
        "logs:PutLogEvents"
      ],
      "Resource": "arn:aws:logs:*:*:*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "ec2:CreateNetworkInterface",
        "ec2:DescribeNetworkInterfaces",
        "ec2:DeleteNetworkInterface"
      ],
      "Resource": "*",
      "Condition": {
        "StringEquals": {
          "ec2:Vpc": "arn:aws:ec2:*:*:vpc/<VPC_ID>"
        }
      }
    }
  ]
}
EOF

# Attach policy to role
aws iam put-role-policy \
  --role-name lambda-delgado-lms \
  --policy-name delgado-lms-policy \
  --policy-document file://lambda-policy.json
```

## Deployment Steps

### 1. Prepare Application Code

```bash
# Clone repository
git clone https://github.com/jtaylort814/delgado-lms.git
cd delgado-lms

# Install dependencies
npm install

# Build application
npm run build

# Create deployment package
zip -r delgado-lms-lambda.zip . \
  -x "node_modules/*" "tests/*" ".git/*" ".*" "README*"
```

### 2. Deploy Lambda Function

```bash
# Create Lambda function
aws lambda create-function \
  --function-name delgado-lms-api \
  --runtime nodejs20.x \
  --role arn:aws:iam::YOUR_ACCOUNT_ID:role/lambda-delgado-lms \
  --handler server/index.handler \
  --zip-file fileb://delgado-lms-lambda.zip \
  --timeout 30 \
  --memory-size 512 \
  --environment "Variables={
    NODE_ENV=production,
    AUTH_MODE=cognito,
    COGNITO_USER_POOL_ID=<POOL_ID>,
    COGNITO_CLIENT_ID=<CLIENT_ID>,
    COGNITO_CLIENT_SECRET=<SECRET>,
    COGNITO_DOMAIN=https://delgado.auth.us-east-1.amazoncognito.com,
    COGNITO_REDIRECT_URI=https://your-domain.example.com/api/auth/cognito/callback,
    S3_BUCKET=delgado-lms-assets-prod,
    AWS_REGION=us-east-1
  }" \
  --region us-east-1
```

### 3. Create API Gateway

```bash
# Create REST API
aws apigateway create-rest-api \
  --name delgado-lms-api \
  --region us-east-1
```

Then use AWS Console or Terraform to:
- Create proxy resource: `{proxy+}`
- Create ANY method on proxy resource
- Configure Lambda integration
- Deploy to production stage
- Enable CORS

### 4. Set Up Static Assets

```bash
# Create S3 bucket for frontend
aws s3 mb s3://delgado-lms-static --region us-east-1

# Upload static files
aws s3 sync _site/ s3://delgado-lms-static/ \
  --region us-east-1 \
  --cache-control "max-age=31536000"

# Upload index.html with no-cache
aws s3 cp index.html s3://delgado-lms-static/index.html \
  --cache-control "max-age=0, no-cache, no-store, must-revalidate"
```

### 5. Configure CloudFront (Optional)

For better performance and HTTPS, set up CloudFront distribution pointing to:
- S3 bucket for static assets
- API Gateway for backend

## Configuration

### Environment Variables

Create a `.env.production` file with:

```env
NODE_ENV=production
AUTH_MODE=cognito
DATABASE_URL=<FROM_SECRETS_MANAGER>
COGNITO_USER_POOL_ID=<POOL_ID>
COGNITO_CLIENT_ID=<CLIENT_ID>
COGNITO_CLIENT_SECRET=<SECRET>
COGNITO_DOMAIN=https://delgado.auth.us-east-1.amazoncognito.com
COGNITO_REDIRECT_URI=https://your-domain.example.com/api/auth/cognito/callback
S3_BUCKET=delgado-lms-assets-prod
AWS_REGION=us-east-1
MFA_REQUIRED_FOR_ADMINS=true
SESSION_SECRET=<GENERATE_RANDOM_VALUE>
```

**Never commit credentials to version control.**

### Database Migrations

After deploying Lambda and RDS:

```bash
# Apply database schema
# This runs automatically on first Lambda invocation
# Or manually run:
npm run db:migrate
```

## Post-Deployment

### 1. Create Initial Admin Account

```bash
# Using Cognito console or CLI
aws cognito-idp admin-create-user \
  --user-pool-id <POOL_ID> \
  --username admin@delgado.example.com \
  --message-action SUPPRESS \
  --temporary-password TempPassword123! \
  --region us-east-1

# Add to Admins group
aws cognito-idp admin-add-user-to-group \
  --user-pool-id <POOL_ID> \
  --username admin@delgado.example.com \
  --group-name Admins \
  --region us-east-1
```

### 2. Configure Email (SES)

```bash
# Verify email domain in SES
aws ses verify-domain-identity \
  --domain delgado.example.com \
  --region us-east-1

# Request production access (if in SES sandbox)
# Note: This requires AWS support request
```

### 3. Test Authentication Flow

1. Navigate to login page
2. Use admin account to sign in
3. Complete MFA setup (if configured for admins)
4. Verify redirect to admin dashboard
5. Create test driver and office employee accounts
6. Test role-based access control

### 4. Configure Monitoring

```bash
# Enable CloudWatch logs
aws logs create-log-group --log-group-name /aws/lambda/delgado-lms-api

# Create CloudWatch alarms
aws cloudwatch put-metric-alarm \
  --alarm-name delgado-lms-errors \
  --alarm-description "Alert on Lambda errors" \
  --metric-name Errors \
  --namespace AWS/Lambda \
  --statistic Sum \
  --period 300 \
  --threshold 5 \
  --comparison-operator GreaterThanThreshold \
  --evaluation-periods 1
```

## Troubleshooting

### Lambda Cannot Connect to RDS

**Issue**: Lambda times out when connecting to RDS

**Solution**:
1. Ensure Lambda has VPC access configured
2. Check Security Group allows Lambda to RDS (port 5432)
3. Verify DATABASE_URL in Secrets Manager

### Cognito Login Redirect Loop

**Issue**: User redirects back to login after sign-in

**Solution**:
1. Verify COGNITO_REDIRECT_URI matches App Client settings
2. Check domain is HTTPS
3. Verify CORS configuration in API Gateway

### S3 Access Denied

**Issue**: Lambda cannot write files to S3

**Solution**:
1. Verify S3_BUCKET environment variable is correct
2. Check Lambda IAM role has s3:PutObject permission
3. Verify bucket policy allows Lambda role

### Database Connection Errors

**Issue**: "Could not connect to database"

**Solution**:
1. Verify DATABASE_URL is correct
2. Check RDS instance is running
3. Verify security group allows Lambda
4. Test connection with psql (if available)

## Security Best Practices

1. **Never commit secrets** to version control
   - Use Secrets Manager for all credentials
   - Use `.env.example` with placeholders only

2. **Enable MFA** for all admin accounts
   - Enforce in Cognito settings
   - Verify in application logic

3. **Use HTTPS** for all communication
   - Configure custom domain with ACM certificate
   - Redirect HTTP to HTTPS

4. **Enable logging and monitoring**
   - CloudWatch Logs for Lambda
   - Audit events in RDS for user actions
   - CloudTrail for AWS API calls

5. **Restrict IAM permissions**
   - Use principle of least privilege
   - Use separate roles per environment
   - Rotate access keys regularly

6. **Backup database regularly**
   - Enable RDS automated backups (30+ days)
   - Test backup restoration
   - Store backups in separate AWS account if possible

7. **Enable encryption**
   - Encryption at rest for RDS and S3
   - Encryption in transit (HTTPS/TLS)
   - Use AWS Secrets Manager for key rotation

8. **Audit and compliance**
   - Review audit logs regularly
   - Track all user account changes
   - Maintain compliance documentation

## Cost Estimation

Approximate monthly costs for small deployment (US East 1):

| Service | Instance | Estimated Cost |
|---------|----------|-----------------|
| Cognito | Per auth | ~$0.50 (or included in AWS free tier) |
| Lambda | 512MB, 1M requests | ~$3-10 |
| RDS | db.t3.micro | ~$10-15 |
| S3 | 10GB storage | ~$0.23 |
| CloudFront | 1GB transfer | ~$0.085 |
| **Total** | | **~$14-30** |

*Note: Costs vary based on usage. Enable billing alerts and monitor CloudWatch.*

## Support and Updates

- **Documentation**: See README.md and API_DOCUMENTATION.md
- **Security Updates**: Follow AWS security bulletins
- **Dependencies**: Keep Node.js and packages updated
- **Monitoring**: Check CloudWatch daily during first week

## Next Steps

1. Configure custom domain and SSL certificate
2. Set up monitoring and alerting
3. Create backup and disaster recovery plan
4. Document runbooks for common operations
5. Train team on deployment procedures
