/**
 * NovaPulse CRM - CSV Import Standard Schema & Column Mapping Definitions (camelCase keys)
 */

export interface StandardFieldDef {
  key: string;
  label: string;
  required?: boolean;
  aliases: string[];
}

export const STANDARD_FIELDS: StandardFieldDef[] = [
  {
    key: 'candidateId',
    label: 'Candidate ID (Preserve / Upsert)',
    aliases: ['candidateid', 'cand_id', 'npid', 'recordid', 'id']
  },
  {
    key: 'candidateName',
    label: 'Candidate Name',
    required: true,
    aliases: ['candidatename', 'name', 'fullname', 'candidate']
  },
  {
    key: 'mobile',
    label: 'Mobile Number',
    required: true,
    aliases: ['mobilenumber', 'mobile', 'phone', 'phonenumber', 'contact', 'contactnumber', 'primarymobile']
  },
  {
    key: 'alternateMobile',
    label: 'Alternate Mobile',
    aliases: ['alternatemobile', 'alternatephone', 'altmobile', 'altphone', 'secondarymobile', 'secondaryphone', 'otherphone']
  },
  {
    key: 'email',
    label: 'Email ID',
    aliases: ['emailid', 'email', 'mail', 'emailaddress', 'e-mail']
  },
  {
    key: 'designation',
    label: 'Designation Applied',
    aliases: ['designationapplied', 'designation', 'role', 'position', 'jobrole', 'jobtitle', 'appliedfor', 'department', 'profile']
  },
  {
    key: 'currentLocation',
    label: 'Current Location',
    aliases: ['currentlocation', 'location', 'city', 'currentcity', 'residence']
  },
  {
    key: 'experience',
    label: 'Experience',
    aliases: ['experience', 'exp', 'totalexp', 'totalexperience', 'workexp', 'workexperience', 'yrsofexp']
  },
  {
    key: 'currentSalary',
    label: 'Current Salary',
    aliases: ['currentsalary', 'currentctc', 'ctc', 'presentsalary', 'salary']
  },
  {
    key: 'expectedSalary',
    label: 'Expected Salary',
    aliases: ['expectedsalary', 'expectedctc', 'ectc', 'expctc']
  },
  {
    key: 'noticePeriod',
    label: 'Notice Period',
    aliases: ['noticeperiod', 'notice', 'np', 'noticeperioddays']
  },
  {
    key: 'source',
    label: 'Source',
    aliases: ['source', 'candidatesource', 'portal', 'leadsource', 'channel']
  },
  {
    key: 'clientName',
    label: 'Client Name',
    aliases: ['clientname', 'client', 'company', 'companyname', 'organization', 'account', 'process', 'employer']
  },
  {
    key: 'assignedHR',
    label: 'Assigned HR',
    aliases: ['assignedhr', 'hr', 'recruiter', 'assignedrecruiter', 'hrname', 'recruitername', 'owner', 'assignedto']
  },
  {
    key: 'hrEmail',
    label: 'HR Email',
    aliases: ['hremail', 'recruiteremail', 'emailhr', 'owneremail']
  },
  {
    key: 'callingDisposition',
    label: 'Calling Disposition',
    aliases: ['callingdisposition', 'disposition']
  },
  {
    key: 'subDisposition',
    label: 'Sub-Disposition',
    aliases: ['subdisposition']
  },
  {
    key: 'pipelineStage',
    label: 'Pipeline Stage',
    aliases: ['pipelinestage', 'stage', 'status', 'candidatestatus', 'pipelinestatus']
  },
  {
    key: 'connectStatus',
    label: 'Connect Status',
    aliases: ['connectstatus', 'connect']
  },
  {
    key: 'interviewDate',
    label: 'Interview Date',
    aliases: ['interviewdate', 'lineupdate']
  },
  {
    key: 'joiningDate',
    label: 'Joining Date',
    aliases: ['joiningdate', 'doj']
  },
  {
    key: 'remarks',
    label: 'Remarks',
    aliases: ['remarks', 'notes', 'comments', 'feedback', 'remark']
  },
  {
    key: 'industry',
    label: 'Industry',
    aliases: ['industry', 'industrysector', 'domain', 'sector', 'vertical', 'category']
  }
];
