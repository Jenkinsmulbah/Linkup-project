"use strict";
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require("@aws-sdk/client-s3");
let client;
function storageConfigured(){return Boolean(process.env.LINKUP_PROFILE_STORAGE_ENDPOINT&&process.env.LINKUP_PROFILE_STORAGE_BUCKET&&process.env.LINKUP_PROFILE_STORAGE_ACCESS_KEY_ID&&process.env.LINKUP_PROFILE_STORAGE_SECRET_ACCESS_KEY);}
function getClient(){if(!storageConfigured())throw new Error("Profile photo storage is not configured.");if(!client)client=new S3Client({endpoint:process.env.LINKUP_PROFILE_STORAGE_ENDPOINT,region:process.env.LINKUP_PROFILE_STORAGE_REGION||"auto",forcePathStyle:false,credentials:{accessKeyId:process.env.LINKUP_PROFILE_STORAGE_ACCESS_KEY_ID,secretAccessKey:process.env.LINKUP_PROFILE_STORAGE_SECRET_ACCESS_KEY}});return client;}
async function putProfilePhoto(key,body,contentType){return getClient().send(new PutObjectCommand({Bucket:process.env.LINKUP_PROFILE_STORAGE_BUCKET,Key:key,Body:body,ContentType:contentType,CacheControl:"public, max-age=31536000, immutable"}));}
async function getProfilePhoto(key){return getClient().send(new GetObjectCommand({Bucket:process.env.LINKUP_PROFILE_STORAGE_BUCKET,Key:key}));}
async function deleteProfilePhoto(key){return getClient().send(new DeleteObjectCommand({Bucket:process.env.LINKUP_PROFILE_STORAGE_BUCKET,Key:key}));}
module.exports={storageConfigured,putProfilePhoto,getProfilePhoto,deleteProfilePhoto};
